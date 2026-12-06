"use client";

import { Progress, Tag } from "antd";
import { compareOrderQuantities } from "./orderQuantityComparison";
import styles from "./orderQuantityStatus.module.css";

export function OrderQuantityStatus({
  deliveredQuantity,
  quoteQuantity,
}: {
  deliveredQuantity: number | null;
  quoteQuantity: number | null;
}) {
  const comparison = compareOrderQuantities(deliveredQuantity, quoteQuantity);
  if (!comparison) return null;
  const { state, label, delivered, quoted } = comparison;
  const percentage = Math.round((delivered / quoted) * 100);
  const appearance = {
    matched: { color: "#16a34a", tagColor: "success" },
    partial: { color: "#ef2222", tagColor: "error" },
    exceeds: { color: "#1677ff", tagColor: "blue" },
  }[state];

  return (
    <div className={styles.panel} data-state={state} role="status" title={`${percentage}% delivered`}>
      <strong className={styles.counts} title="Delivered / Quote">
        {delivered} / {quoted}
      </strong>
      <Tag className={styles.status} color={appearance.tagColor}>{label}</Tag>
      <Progress
        className={styles.progress}
        percent={Math.min(percentage, 100)}
        showInfo={false}
        strokeColor={appearance.color}
        railColor="rgba(0, 0, 0, 0.06)"
        size="small"
        strokeWidth={4}
        aria-label={`${label}: delivered ${delivered} of ${quoted} quoted pieces (${percentage}%)`}
      />
    </div>
  );
}
