// Vitest setup for every project: temp directories made by tests are removed after each file.

import { afterAll } from "vitest";
import { removeTempDirs } from "./env.ts";

afterAll(() => removeTempDirs());
