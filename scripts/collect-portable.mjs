import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";

const executableName = "multi-webview-tester.exe";
const source = path.resolve("src-tauri", "target", "release", executableName);
const outputDirectory = path.resolve("portable-dist");
const output = path.join(outputDirectory, "Multi WebView Tester.exe");

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
await copyFile(source, output);

console.log(`Portable production build: ${output}`);
