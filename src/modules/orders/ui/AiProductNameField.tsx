"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Alert, Button, Input, Typography } from "antd";
import { InlineActionInput } from "@/shared/ui/InlineActionInput";
import styles from "./orderItemCatalogue.module.css";

type Props = {
  name: string;
  variant: string;
  orderId: string;
  itemId: string;
  imageUrl: string;
  disabled: boolean;
  onChange: (name: string) => void;
};

type State = { input: string } & (
  | { kind: "loading" }
  | { kind: "error"; message: string }
);

const unavailable = "AI suggestion unavailable. You can still enter a name manually.";
const suggestLabel = "Suggest name with AI";
const sparklesIcon = (
  <svg data-icon="sparkles" width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M9.25 1.75c1.15 4.4 3.1 6.35 7.5 7.5-4.4 1.15-6.35 3.1-7.5 7.5-1.15-4.4-3.1-6.35-7.5-7.5 4.4-1.15 6.35-3.1 7.5-7.5Z" />
    <path d="M18.5 14.3c.62 2.22 1.78 3.38 4 4-2.22.62-3.38 1.78-4 4-.62-2.22-1.78-3.38-4-4 2.22-.62 3.38-1.78 4-4Z" />
  </svg>
);

export function AiProductNameField({ name, variant, orderId, itemId, imageUrl, disabled, onChange }: Props) {
  const nameId = useId();
  const detailsId = useId();
  const [details, setDetails] = useState("");
  const [state, setState] = useState<State>();
  const activeRequest = useRef<AbortController | null>(null);

  const currentName = name.trim();
  const productDetails = details.trim();
  const photo = imageUrl.trim();
  const input = JSON.stringify({ orderId, itemId, details: productDetails, currentName, variant: variant.trim(), imageUrl: photo });
  const current = state?.input === input ? state : undefined;
  const canSuggest = Boolean(photo) || productDetails.length >= 8 || currentName.length >= 8;

  // A late response must not fill a different item or a changed form.
  useEffect(() => () => activeRequest.current?.abort(), [input, disabled]);

  function cancelSuggestion() {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setState(undefined);
  }

  async function getSuggestion() {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setState({ input, kind: "loading" });

    try {
      const response = await fetch("/api/products/name-suggestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: input,
        signal: controller.signal,
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (result?.code === "product_photo_unavailable") {
        setState({ input, kind: "error", message: "AI couldn’t read this order item’s photo. You can still enter a name manually." });
        return;
      }
      if (response.status === 429 && result?.code === "product_name_busy") {
        setState({ input, kind: "error", message: "AI suggestions are busy or have reached their limit. Try again later or enter a name manually." });
        return;
      }
      if (response.status === 409 && result?.code === "product_photo_changed") {
        setState({ input, kind: "error", message: "Reopen the dialog to use the updated order photo." });
        return;
      }
      if (!response.ok || typeof result?.suggestion !== "string" ||
          !result.suggestion.trim() || result.suggestion.length > 200) throw new Error("Invalid suggestion");
      onChange(result.suggestion.trim());
    } catch {
      if (!controller.signal.aborted) setState({ input, kind: "error", message: unavailable });
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setState(previous => previous?.kind === "loading" ? undefined : previous);
      }
    }
  }

  return (
    <div className={styles.aiName}>
      <label htmlFor={nameId}>Product name</label>
      <InlineActionInput id={nameId} value={name} placeholder="Enter a product name" maxLength={200} disabled={disabled}
        onChange={event => { cancelSuggestion(); onChange(event.target.value); }}
        suffix={<Button type="text" className={styles.aiNameButton} htmlType="button" icon={sparklesIcon}
          aria-label={suggestLabel} title={suggestLabel} disabled={disabled || !canSuggest || current?.kind === "loading"}
          loading={current?.kind === "loading"} onClick={() => void getSuggestion()} />} />
      {photo && <Typography.Text type="secondary">AI uses this order item’s photo.</Typography.Text>}
      <label htmlFor={detailsId}>Product details for AI</label>
      <Input id={detailsId} value={details} maxLength={200} disabled={disabled}
        placeholder={photo ? "Optional details, such as size or material" : "e.g. Muted green glazed stoneware rice bowl, 14 cm"}
        onChange={event => { cancelSuggestion(); setDetails(event.target.value); }} />
      <div aria-live="polite">
        {current?.kind === "loading" && <Typography.Text type="secondary">Generating a suggestion…</Typography.Text>}
        {current?.kind === "error" && <Alert type="warning" showIcon title={current.message} />}
      </div>
    </div>
  );
}
