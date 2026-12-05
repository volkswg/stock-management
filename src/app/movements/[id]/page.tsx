import type { Metadata } from "next";
import { Suspense } from "react";
import { MovementDetailPage } from "./MovementDetailPage";

export const metadata: Metadata = {
  title: "Movement details",
  description: "Review and update movement items.",
};

export default async function MovementPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <Suspense fallback={null}>
      <MovementDetailPage key={id} movementMasterId={id} />
    </Suspense>
  );
}
