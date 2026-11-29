const driveHost = "drive.google.com";
const legacyImageHost = "lh3.googleusercontent.com";
const downloadHost = "drive.usercontent.google.com";
const fileToken = /^[A-Za-z0-9_-]{1,200}$/;
const driveQueryPaths = new Set(["/open", "/uc", "/thumbnail"]);

/** Use only Drive thumbnails for display. Keep the viewer separate for explicit navigation. */
export function drivePhotoPreview(source: string, width = 600): { preview: string; driveViewer?: string } {
  let url: URL;
  try {
    url = new URL(source.startsWith("//") ? `https:${source}` : source);
  } catch {
    return { preview: source };
  }
  const { hostname, pathname, searchParams } = url;
  const isDrive = hostname === driveHost || hostname === downloadHost ||
    (hostname === legacyImageHost && pathname.startsWith("/d/"));
  if (!isDrive) return { preview: source };
  if (!["https:", "http:"].includes(url.protocol) || url.port || url.username || url.password) {
    return { preview: "" };
  }

  let id: string | null | undefined;
  if (hostname === driveHost) {
    id = pathname.match(/^\/file\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)(?:\/view|\/preview)?\/?$/)?.[1] ??
      (driveQueryPaths.has(pathname) ? searchParams.get("id") : null);
  } else if (hostname === downloadHost && pathname === "/download") {
    id = searchParams.get("id");
  } else if (hostname === legacyImageHost) {
    id = pathname.match(/^\/d\/([A-Za-z0-9_-]+)\/?$/)?.[1];
  }
  if (!id || !fileToken.test(id)) return { preview: "" };

  const thumbnail = new URL("https://drive.google.com/thumbnail");
  thumbnail.searchParams.set("id", id);
  thumbnail.searchParams.set("sz", `w${width}`);
  const viewer = new URL(`https://drive.google.com/file/d/${id}/view`);
  const resourceKey = searchParams.get("resourcekey");
  if (resourceKey && fileToken.test(resourceKey)) {
    thumbnail.searchParams.set("resourcekey", resourceKey);
    viewer.searchParams.set("resourcekey", resourceKey);
  }
  return { preview: thumbnail.href, driveViewer: viewer.href };
}
