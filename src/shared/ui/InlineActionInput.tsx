"use client";

import { Input, type InputProps } from "antd";
import styles from "./inlineActionInput.module.css";

// Use suffix for an inline control. The caller owns the action and its state.
export function InlineActionInput({ className, suffix, ...inputProps }: InputProps) {
  const fieldClass = suffix ? [styles.hasAction, className].filter(Boolean).join(" ") : className;
  return <Input {...inputProps} className={fieldClass} suffix={suffix} />;
}
