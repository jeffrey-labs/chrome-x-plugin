import { describe, expect, it } from "vitest";
import { PSCP_ORIGIN_RULE_ID, pscpOriginRules } from "../src/background/pscp-headers";

describe("pscp origin rewrite", () => {
  it("rewrites extension requests to pscp.tv as https://x.com", () => {
    const [rule] = pscpOriginRules();
    expect(rule.id).toBe(PSCP_ORIGIN_RULE_ID);
    expect(rule.condition.urlFilter).toBe("||pscp.tv/");
    expect(rule.condition.tabIds).toEqual([-1]);
    expect(rule.condition.resourceTypes).toEqual(["xmlhttprequest", "websocket", "other"]);
    expect(rule.action.requestHeaders).toEqual([
      { header: "Origin", operation: "set", value: "https://x.com" },
      { header: "Referer", operation: "set", value: "https://x.com/" }
    ]);
  });
});
