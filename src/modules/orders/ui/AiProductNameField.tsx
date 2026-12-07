"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Alert, Button, Input, Typography } from "antd";
import styles from "./orderItemCatalogue.module.css";

type Props = {
  name: string;
  variant: string;
  disabled: boolean;
  onChange: (name: string) => void;
};

type State = { input: string } & (
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "suggestion"; name: string }
);

export function AiProductNameField({ name, variant, disabled, onChange }: Props) {
  const nameId = useId();
  const detailsId = useId();
  const [details, setDetails] = useState("");
  const [state, setState] = useState<State>();
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => () => activeRequest.current?.abort(), []);

  const currentName = name.trim();
  const productDetails = details.trim();
  const input = JSON.stringify({ details: productDetails, currentName, variant: variant.trim() });
  const current = state?.input === input ? state : undefined;
  const canSuggest = productDetails.length >= 8 || currentName.length >= 8;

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
      if (!response.ok || typeof result?.suggestion !== "string" ||
          !result.suggestion.trim() || result.suggestion.length > 200) throw new Error("Invalid suggestion");
      if (!controller.signal.aborted) setState({ input, kind: "suggestion", name: result.suggestion });
    } catch {
      if (!controller.signal.aborted) setState({ input, kind: "error" });
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
    }
  }

  return (
    <div className={styles.aiName}>
      <label htmlFor={nameId}>Product name</label>
      <div className={styles.aiNameControls}>
        <Input id={nameId} value={name} maxLength={200} disabled={disabled} onChange={event => onChange(event.target.value)} />
        <Button htmlType="button" disabled={disabled || !canSuggest || current?.kind === "loading"}
          loading={current?.kind === "loading"} onClick={() => void getSuggestion()}>
          Suggest name with AI
        </Button>
      </div>
      <label htmlFor={detailsId}>Product details for AI</label>
      <Input id={detailsId} value={details} maxLength={200} disabled={disabled}
        placeholder="e.g. Muted green glazed stoneware rice bowl, 14 cm"
        onChange={event => setDetails(event.target.value)} />
      <div aria-live="polite">
        {current?.kind === "loading" && <Typography.Text type="secondary">Generating a suggestion…</Typography.Text>}
        {current?.kind === "error" && <Alert type="warning" showIcon title="AI suggestion unavailable. You can still enter a name manually." />}
        {current?.kind === "suggestion" && (
          <div className={styles.aiNameControls}>
            <Typography.Text>{current.name}</Typography.Text>
            <Button htmlType="button" disabled={disabled} onClick={() => { onChange(current.name); setState(undefined); }}>
              Use this name
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
