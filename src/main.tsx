import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PincushionDesk } from "@/components/pincushion/pincushion-desk.tsx";
import "./styles.css";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <PincushionDesk />
    </StrictMode>,
  );
}
