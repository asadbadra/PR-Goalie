import { describe, expect, it } from "vitest";
import { banner } from "../src/index.js";

describe("banner", () => {
  it("gives the project name followed by its version", () => {
    expect(banner()).toMatch(/^pr-goalie \d+\.\d+\.\d+$/);
  });
});
