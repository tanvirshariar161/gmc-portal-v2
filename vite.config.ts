import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Version 3 runs beside version 1 (5174) and version 2 (5175), so it takes 5176.
export default defineConfig({
  plugins: [react()],
  server: { port: 5176, strictPort: true },
  preview: { port: 4176 }
});
