import { createFileRoute } from "@tanstack/react-router";
import { RideApp } from "@/components/ride-app";

export const Route = createFileRoute("/")({
  ssr: false,
  component: RideApp,
});
