import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./themes.css";
import "./index.css";
import { refuseDrops } from "./host.ts";
import { startSettings } from "./settings.ts";

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");

startSettings();
// No link dropped on the window navigates it (host.ts).
refuseDrops();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
