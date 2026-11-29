import { LineMessageType, type LineEvent } from "@/shared/types/line-protocol";
import { isActiveOrderCreateState } from "@/modules/orders/rules";
import { parseQuantity, summarizeMovementJourney } from "@/modules/inventory/quantity";
import type { MovementJourneyItem } from "@/modules/inventory/contracts";
import { MovementStartCommandEnum, UserStateFlowName, type MovementState, type MovementImageUploadProgress, type MovementCreateMode, type MovementEventClassification } from "../contracts";
import type { WorkflowContext, WorkflowImages, WorkflowLine, WorkflowRuntime, MovementShop } from "./ports/workflows";
import { isMovementStartCommand } from "./classify-event";
import { resumeLegacyMovement, saveMovementState } from "./sessions";
import { replyText } from "./reply";
const START_CHOICES = [["Create New", "create:new-movement"], ["Resume Unfinished", "resume:movement"]];
function savedPhotoCounts(items: MovementJourneyItem[], shop: string, shopId?: string) {
    // Count unique confirmed image-bearing rows, not delivery order or image-set index.
    const photos = new Map(items.filter((row) => row.id && String(row.imageUrl || "").trim())
        .map((row) => [String(row.id), row]));
    return {
        shopPhotosSaved: [...photos.values()].filter((row) => shopId ? row.shopId === shopId : row.shop === shop).length,
        movementPhotosSaved: photos.size,
    };
}
// Routing has already resolved the movement session for this event.
export async function handleMovementEvent<Bytes>({ event, session, context, drive, line, publicBaseUrl, createMode = "quantity_photo", imageUpload, runtime, }: {
    runtime: WorkflowRuntime;
    event: MovementEventClassification["event"];
    session: MovementEventClassification["session"];
    context: WorkflowContext;
    drive: () => WorkflowImages<Bytes> | undefined;
    line: WorkflowLine<Bytes>;
    publicBaseUrl: string;
    createMode?: MovementCreateMode;
    imageUpload?: MovementImageUploadProgress;
}): Promise<void> {
    const shops = await context.shops();
    const photoOnly = createMode === "photo_only";
    const prompt = (line: WorkflowLine<Bytes>, event: LineEvent, state: MovementState, prefix = "") => promptMovement(line, event, state, prefix, createMode, shops);
    const userId = event.source.userId;
    const text = event.message.text?.trim() || "";
    const command = text.toLowerCase();
    const eventId = event.webhookEventId || event.message.id;
    let state = session.state;
    const { processed } = session;
    if (state && processed) {
        if (state.step === "complete") {
            await summary(line, event, context, state, publicBaseUrl);
        }
        else {
            // Repair the master if the current state saved but its master sync failed.
            const items = await context.inventory.sync(state);
            if (imageUpload && state.step === "close_bag") {
                Object.assign(imageUpload, { alreadySaved: true, shop: state.shop, ...savedPhotoCounts(items, state.shop, state.shopId) });
            }
            const photoSummary = imageUpload?.alreadySaved
                ? `✅ Photo already saved\nPhotos saved for ${state.shop} in this movement: ${imageUpload.shopPhotosSaved}\nMovement photos saved: ${imageUpload.movementPhotosSaved}\n\n`
                : "";
            await prompt(line, event, state, photoSummary);
        }
        if (imageUpload)
            imageUpload.completed = true;
        return;
    }
    if (isMovementStartCommand(command)) {
        const orderState = await context.sessions.findLatest(userId, UserStateFlowName.OrderCreate);
        if (orderState && isActiveOrderCreateState(orderState.state)) {
            await replyText(line, event, "Please complete your pending order before creating a movement.");
            return;
        }
        if (command === MovementStartCommandEnum.CreateMovement) {
            const source=await context.inventory.source();
            if(!source){await replyText(line,event,'The default movement source needs operator configuration. No movement was started.');return;}
            await replyText(line, event, `📦 Stock movement\nMove products from ${source.name} to a shop.\n\nTap Create New to start, or Resume Unfinished to continue.`, START_CHOICES);
            return;
        }
        if (command === MovementStartCommandEnum.ResumeMovement) {
            let resumed = state && state.step !== "complete" ? state : await resumeLegacyMovement(context, userId, runtime);
            if (resumed && photoOnly && ["quantity", "product_image"].includes(resumed.step)) {
                resumed = { ...resumed, step: "close_bag", quantity: "", remark: "", imageUrl: "" };
            }
            if (!resumed) {
                await replyText(line, event, "No unfinished movement was found.", START_CHOICES.slice(0, 1));
            }
            else {
                if(!resumed.fromLocationId&&(await context.inventory.items(resumed.masterId)).length){await replyText(line,event,'This saved movement needs location mapping by the operator. Your progress is kept.');return;}
                const source=await context.inventory.source(resumed.fromLocationId);
                const destination=resumed.shopId?await context.inventory.destination(resumed.shopId,resumed.toLocationId):undefined;
                if(!source||(resumed.shopId&&!destination)){await replyText(line,event,'The saved movement locations need operator review. Your progress is kept.');return;}
                resumed={...resumed,fromLocationId:source.id,fromLocationName:source.name,...(destination?{toLocationId:destination.id}:{})};
                await saveMovementState(context.movements, { ...resumed, lastEventId: eventId }, runtime);
                await prompt(line, event, resumed, `↩️ Movement resumed\nRef: ${resumed.masterId}\n\n`);
            }
            return;
        }
        const source=await context.inventory.source();
        if(!source){await replyText(line,event,'The default movement source needs operator configuration. No movement was started.');return;}
        const masterId = `MOVE-${runtime.createId()}`;
        const next: MovementState = {
            masterId, itemId: `MOVED-${runtime.createId()}`, userId, step: "shop",
            startedAt: runtime.eventTime(() => event.timestamp), shop: "",fromLocationId:source.id,fromLocationName:source.name,
            quantity: "", remark: "", imageUrl: "", lastEventId: eventId,
        };
        await saveMovementState(context.movements, next, runtime);
        await context.inventory.sync(next);
        await prompt(line, event, next, `📦 New movement started\nRef: ${masterId}\n\n`);
        return;
    }
    if (!state || state.step === "complete") {
        if (imageUpload)
            imageUpload.ignored = true;
        return;
    }
    if(!state.fromLocationId){await replyText(line,event,'This saved movement needs location mapping by the operator. Your progress is kept.');return;}
    const source=await context.inventory.source(state.fromLocationId);
    if(!source){await replyText(line,event,'The saved source location is unavailable. Your movement progress is kept.');return;}
    state={...state,fromLocationName:source.name};
    if(state.shopId&&state.toLocationId&&!(await context.inventory.destination(state.shopId,state.toLocationId))){await replyText(line,event,'The saved destination location is unavailable. Your movement progress is kept.');return;}
    // Old context JSON and already-visible NJ/YY buttons are resolved only by
    // unique master names or retained labels explicitly linked during backfill.
    if (state.shop && !state.shopId) {
        const candidates = matchingShops(shops, state.shop);
        const selected = selection(shops, text, state.masterId);
        const shop = selected || (candidates.length === 1 ? candidates[0] : undefined);
        if (!shop) {
            await chooseShop(line, event, state, shops, "The saved destination needs confirmation. Your quantities and upload progress are kept.\n\n", shopPage(text, state.masterId) || 0);
            return;
        }
        const mapped=await context.inventory.destination(shop.id);
        if(!mapped){await replyText(line,event,'This shop needs a stock location configured by the operator. Your movement progress is kept.');return;}
        state = { ...state, shopId: shop.id,toLocationId:mapped.id, ...(selected ? { shop: shop.name } : {}) };
        await saveMovementState(context.movements, state, runtime);
        if (selected) { await prompt(line, event, state, "Destination confirmed. Continue the pending step.\n\n"); return; }
    }
    // Distinct LINE events may repeat an old button after the first selection.
    // Never feed encoded IDs (which contain digits) into quantity parsing.
    if (state.step !== "shop" && (text.startsWith("movement:shop:") || text.startsWith("movement:shops:"))) {
        await prompt(line, event, state);
        return;
    }
    // A removed shop must be reviewed before downloading/uploading a new photo.
    if (state.shopId && !shops.some(shop => shop.id === state!.shopId && !shop.deleted) && event.message.type === LineMessageType.Image) {
        await replyText(line, event, "The saved shop is unavailable. Your movement progress is kept. Ask the operator to review this destination before resending the photo.");
        return;
    }
    if (command === "create:order" || command === "create:purchase-order") {
        await prompt(line, event, state, "Please complete your movement before starting an order.\n");
        return;
    }
    if(state.shopId&&!state.toLocationId&&state.step!=='shop'){
        await replyText(line,event,'The saved destination needs location mapping by the operator. Your movement progress is kept.');return;
    }
    if (event.message.type === LineMessageType.Image) {
        const acceptsPhoto = photoOnly
            ? Boolean(state.shop) && ["quantity", "product_image", "close_bag"].includes(state.step)
            : state.step === "product_image";
        if (!acceptsPhoto) {
            if (imageUpload)
                imageUpload.ignored = true;
            await prompt(line, event, state);
            return;
        }
        if (!state.shopId) {
            await replyText(line, event, "The saved destination has no shop identity. Your progress is kept. Ask the operator to confirm the destination before resending the photo.");
            return;
        }
        // Photo-only IDs belong to the incoming image, not the shared session cursor.
        // Distinct images can never consume the same item ID or pending quantity.
        const imageState = photoOnly ? {
            ...state, itemId: `MOVED-LINE-${event.message.id}`, quantity: "", remark: "", imageUrl: "",
        } : state;
        await saveImage({ state: imageState, event, eventId, context, drive: drive(), line, createMode, existingItems: session.photoItems, imageUpload, runtime });
        return;
    }
    let next: MovementState = { ...state, lastEventId: eventId };
    if (state.step === "shop") {
        const page = shopPage(text, state.masterId);
        if (page !== undefined) { await chooseShop(line, event, state, shops, "", page); return; }
        const byId = selection(shops, text, state.masterId);
        const candidates = text.startsWith("movement:") ? [] : matchingShops(shops.filter(shop => shop.active), text);
        const shop = byId || (candidates.length === 1 ? candidates[0] : undefined);
        if (!shop) {
            await prompt(line, event, state);
            return;
        }
        const destination=await context.inventory.destination(shop.id);
        if(!destination){await replyText(line,event,'This shop needs a stock location configured by the operator. Your movement progress is kept.');return;}
        next = { ...next, shop: shop.name, shopId: shop.id,toLocationId:destination.id, step: photoOnly ? "close_bag" : "quantity" };
    }
    else if (state.step === "quantity" || state.step === "close_bag") {
        if ((photoOnly || state.step === "close_bag") && command === "close bag") {
            next.step = "bag_closed";
        }
        else {
            if (photoOnly) {
                await prompt(line, event, state, "Set quantities and notes on the movement web page.\n\n");
                return;
            }
            const parsed = parseQuantity(text);
            if (!parsed) {
                await prompt(line, event, state, "⚠️ Quantity not accepted. Send a number greater than 0.\n\n");
                return;
            }
            next = { ...next, ...parsed, step: "product_image", imageUrl: "" };
        }
    }
    else if (state.step === "bag_closed" && command === "another shop") {
        next = { ...next, step: "shop", itemId: `MOVED-${runtime.createId()}`, shop: "", shopId: undefined,toLocationId:undefined, quantity: "", remark: "", imageUrl: "" };
    }
    else if (state.step === "bag_closed" && ["summary", "movement summary"].includes(command)) {
        await context.inventory.sync(state, true);
        next.step = "complete";
        await saveMovementState(context.movements, next, runtime);
        await summary(line, event, context, next, publicBaseUrl);
        return;
    }
    else {
        await prompt(line, event, state);
        return;
    }
    await saveMovementState(context.movements, next, runtime);
    await prompt(line, event, next);
}
async function saveImage<Bytes>({ state, event, eventId, context, drive, line, createMode, existingItems, imageUpload, runtime }: {
    runtime: WorkflowRuntime;
    state: MovementState;
    event: LineEvent;
    eventId: string;
    context: WorkflowContext;
    drive: WorkflowImages<Bytes> | undefined;
    line: WorkflowLine<Bytes>;
    createMode: MovementCreateMode;
    existingItems?: MovementJourneyItem[];
    imageUpload?: MovementImageUploadProgress;
}): Promise<void> {
    // A stable item ID makes a retry after an uncertain save response idempotent.
    const existing = (existingItems ?? await context.inventory.items(state.masterId)).find((row) => row.id === state.itemId);
    const savedShop = String(existing?.shop || state.shop);
    if (imageUpload)
        Object.assign(imageUpload, { shop: savedShop, alreadySaved: Boolean(existing) });
    let imageUrl = state.imageUrl;
    if (!existing && !imageUrl) {
        if (!drive) {
            if (imageUpload)
                imageUpload.failed = true;
            await replyText(line, event, `⚠️ Photo upload is unavailable\nShop: ${state.shop} | Quantity: ${state.quantity}\nYour progress is saved, but this item is not saved yet.\n\nAsk an administrator to configure Google Drive, then resend the photo.`);
            return;
        }
        let uploadStage = "line_download";
        try {
            const image = await line.downloadMessageContent(event.message!.id);
            const extension = image.contentType === "image/png" ? ".png" : image.contentType === "image/webp" ? ".webp" : ".jpg";
            uploadStage = "drive_upload";
            const file = await drive.uploadImage({ fileName: `${state.itemId}${extension}`, contentType: image.contentType, bytes: image.bytes });
            uploadStage = "drive_result";
            if (!file.webViewLink?.trim())
                throw new Error("Google Drive returned no image URL.");
            imageUrl = file.webViewLink;
            if (imageUpload)
                imageUpload.uploaded = true;
        }
        catch (error) {
            // Never log provider bodies, tokens, URLs or image/business content.
            const message = error instanceof Error ? error.message : "";
            const status = /^(?:Google OAuth refresh failed|Google Drive (?:upload|permission setup|file deletion) failed): (\d{3})\b/.exec(message);
            const reason = /\b(invalid_grant|invalid_client|access_denied|insufficientPermissions|storageQuotaExceeded|rateLimitExceeded|dailyLimitExceeded|notFound|permissionDenied|quotaExceeded)\b/.exec(message);
            // invalid_grant can mean an expired, revoked or otherwise invalid
            // refresh token. Preserve Google's code without guessing which one.
            const oauthRefreshRejected = message.startsWith("Google OAuth refresh failed:") && reason?.[1] === "invalid_grant";
            runtime.error("Movement image upload failed", () => ({
                webhookEventId: event.webhookEventId,
                messageId: event.message?.id,
                stage: uploadStage,
                providerStatus: status ? Number(status[1]) : undefined,
                providerReason: reason?.[1] || "unclassified",
                failureType: oauthRefreshRejected ? "google_oauth_refresh_rejected" : "image_upload_failed",
                recoveryAction: oauthRefreshRejected ? "renew_google_oauth_credentials_and_redeploy" : "review_upload_outcome",
            }));
            if (imageUpload)
                imageUpload.failed = true;
            await replyText(line, event, `⚠️ Photo upload failed\nShop: ${state.shop} | Quantity: ${state.quantity}\nThis item is not saved yet. Your entered quantity is kept.\n\n➡️ Send the product photo again to save this item.`);
            return;
        }
        // Persist the upload URL before writing the item so a retry can reuse it.
        if (createMode !== "photo_only") {
            await saveMovementState(context.movements, { ...state, imageUrl }, runtime);
        }
    }
    if (!existing) {
        const now = runtime.eventTime(() => event.timestamp);
        if (imageUpload)
            imageUpload.saveUncertain = true;
        await context.inventory.append(() => ({ id: state.itemId, masterId: state.masterId, shop: state.shop, shopId: state.shopId, quantity: state.quantity, remark: state.remark, fromLocationId:state.fromLocationId,toLocationId:state.toLocationId,fromLocation: state.fromLocationName||"", toLocation: state.shop, imageUrl, status: "created", createdAt: now, updatedAt: now, stockCounted: false, isNewArrival: false }));
        if (imageUpload)
            Object.assign(imageUpload, { saved: true, saveUncertain: false });
    }
    const savedItems = await context.inventory.sync(state);
    const counts = savedPhotoCounts(savedItems, savedShop, String(existing?.shopId || state.shopId || "") || undefined);
    if (imageUpload)
        Object.assign(imageUpload, counts);
    const photoCountText = `Photos saved for ${savedShop} in this movement: ${counts.shopPhotosSaved}\nMovement photos saved: ${counts.movementPhotosSaved}`;
    if (createMode === "photo_only") {
        // Do not overwrite session progress after a slow upload. Another event may
        // already have closed the bag or selected the next shop.
        await promptMovement(line, event, { ...state, step: "close_bag" }, `✅ ${existing ? "Photo already saved" : "Photo saved"}\nRoute: ${state.fromLocationName} → ${savedShop}\n${photoCountText}\nSet this item's quantity and note on the web page.\n\n`, createMode);
        if (imageUpload)
            imageUpload.completed = true;
        return;
    }
    const next: MovementState = {
        ...state, itemId: `MOVED-${runtime.createId()}`, step: "close_bag",
        quantity: "", remark: "", imageUrl: "", lastEventId: eventId,
    };
    await saveMovementState(context.movements, next, runtime);
    await promptMovement(line, event, next, `✅ Item saved\nRoute: ${state.fromLocationName} → ${savedShop}\nQuantity: ${state.quantity}\nPhoto: saved\n${photoCountText}${state.remark ? `\nBreakdown / note:\n${state.remark}` : ""}\n\n`);
    if (imageUpload)
        imageUpload.completed = true;
}
async function summary<Bytes>(line: WorkflowLine<Bytes>, event: LineEvent, context: WorkflowContext, state: MovementState, publicBaseUrl: string): Promise<void> {
    const rows = await context.inventory.items(state.masterId);
    const totals = summarizeMovementJourney(rows), { quantities, totalQuantity } = totals;
    const shopTotals = Array.from(quantities, ([shop, quantity]) => `• ${state.fromLocationName} → ${shop}: ${quantity}`).join("\n");
    const missingQuantity = totals.missingQuantity();
    const pendingNote = missingQuantity ? `\n\n⚠️ ${missingQuantity} item(s) need quantities. Open the web page to enter notes / quantities.` : "";
    const text = `✅ Movement completed\nRef: ${state.masterId}\n\n${shopTotals || "No items saved."}\n\nItems saved: ${rows.length}\nTotal quantity: ${totalQuantity}${pendingNote}`;
    if (!publicBaseUrl) {
        await replyText(line, event, text);
        return;
    }
    await line.sendReply(event.replyToken, [{ type: "text", text }, {
            type: "template", altText: `Movement summary ${state.masterId}`,
            template: { type: "buttons", title: "Movement completed", text: "View saved items, quantities and product photos.",
                actions: [{ type: "uri", label: "Open detail", uri: `${publicBaseUrl.replace(/\/$/, "")}/movements/${encodeURIComponent(state.masterId)}` }],
            },
        }]);
}
async function promptMovement<Bytes>(line: WorkflowLine<Bytes>, event: LineEvent, state: MovementState, prefix = "", createMode: MovementCreateMode = "quantity_photo", shops: MovementShop[] = []): Promise<void> {
    if (createMode === "photo_only" && ["quantity", "product_image", "close_bag"].includes(state.step)) {
        await replyText(line, event, prefix + `📍 ${state.fromLocationName} → ${state.shop}\n\n➡️ Send product photos. Set quantities and notes on the web page afterward.\n➡️ Finished this bag: tap Close Bag.`, [["Close Bag", "close bag"]]);
        return;
    }
    switch (state.step) {
        case "shop": return chooseShop(line, event, state, shops, prefix);
        case "quantity": return replyText(line, event, prefix + `📍 ${state.fromLocationName} → ${state.shop}\n\n➡️ Send the quantity for one product photo.\nExample: 12\n\nFor a breakdown, put each quantity on a new line:\nขาว 5\nดำ 5\nThe quantities will be added together.`);
        case "product_image": return replyText(line, event, prefix + `📍 ${state.fromLocationName} → ${state.shop}\nQuantity entered: ${state.quantity}${state.remark ? `\nBreakdown / note:\n${state.remark}` : ""}\n\n⏳ Item not saved yet.\n➡️ Send a product photo to save this item.`);
        case "close_bag": return replyText(line, event, prefix + `Next for ${state.shop}:\n• Add another item: send its quantity, then its photo.\n• Finished this bag: tap Close Bag.`, [["Close Bag", "close bag"]]);
        case "bag_closed": return replyText(line, event, prefix + `✅ Bag closed for ${state.shop}\n\n➡️ Another Shop: choose a shop and add more items.\n➡️ Summary: finish this movement and view totals.`, [["Another Shop", "another shop"], ["Summary", "summary"]]);
        case "complete": return replyText(line, event, prefix + "✅ Movement completed\nAll saved items are included.\n\n➡️ Tap Create New to start another movement.", START_CHOICES);
    }
}

function matchingShops(shops: MovementShop[], value: string): MovementShop[] {
    const normalized = value.trim().toUpperCase();
    return shops.filter(shop => !shop.deleted && [shop.name, ...shop.aliases].some(label => label.trim().toUpperCase() === normalized));
}
function selection(shops: MovementShop[], text: string, masterId: string): MovementShop | undefined {
    if (!text.startsWith("movement:shop:") || text.length > 300) return undefined;
    try {
        const parts = text.slice("movement:shop:".length).split(":");
        if (parts.length !== 2 || decodeURIComponent(parts[0]) !== masterId) return undefined;
        return shops.find(shop => shop.id === decodeURIComponent(parts[1]) && shop.active && !shop.deleted);
    } catch { return undefined; }
}
function shopPage(text: string, masterId: string): number | undefined {
    if (!text.startsWith("movement:shops:") || text.length > 300) return undefined;
    try {
        const parts = text.slice("movement:shops:".length).split(":");
        return parts.length === 2 && decodeURIComponent(parts[0]) === masterId && /^(0|[1-9][0-9]{0,5})$/.test(parts[1]) ? Number(parts[1]) : undefined;
    } catch { return undefined; }
}
async function chooseShop<Bytes>(line: WorkflowLine<Bytes>, event: LineEvent, state: MovementState, shops: MovementShop[], prefix = "", requestedPage = 0): Promise<void> {
    const active = shops.filter(shop => shop.active && !shop.deleted);
    if (active.some(shop => !shop.name.trim() || shop.name.length > 300 || `movement:shop:${encodeURIComponent(state.masterId)}:${encodeURIComponent(shop.id)}`.length > 300)) {
        await replyText(line, event, "Shop configuration needs operator review before choosing a destination. Your movement progress is kept.");
        return;
    }
    const pages = Math.max(1, Math.ceil(active.length / 11)), page = Math.min(requestedPage, pages - 1);
    const items = active.slice(page * 11, (page + 1) * 11).map(shop => ({ type: "action" as const, action: {
        type: "postback" as const, label: shortLabel(shop.name),
        displayText: shop.name, data: `movement:shop:${encodeURIComponent(state.masterId)}:${encodeURIComponent(shop.id)}`,
    }}));
    for (const [label, target] of [["Previous shops", page - 1], ["More shops", page + 1]] as const) {
        if (target >= 0 && target < pages) items.push({type:"action",action:{type:"postback",label,displayText:label,data:`movement:shops:${encodeURIComponent(state.masterId)}:${target}`}});
    }
    await line.sendReply(event.replyToken, [{type:"text",text:prefix + (active.length ? `📍 Choose destination shop\nFrom: ${state.fromLocationName}\n\n➡️ Tap a shop.` : "No active shops are configured. Ask the operator to update Shop master, then resume this movement."),...(items.length ? {quickReply:{items}} : {})}]);
}

function shortLabel(name: string): string {
    let label = "";
    for (const character of name) { if (label.length + character.length > 20) break; label += character; }
    return label;
}
