export const PSCP_ORIGIN_RULE_ID = 9001;

export function pscpOriginRules(): chrome.declarativeNetRequest.Rule[] {
  return [{
    id: PSCP_ORIGIN_RULE_ID,
    priority: 1,
    action: {
      type: "modifyHeaders" as chrome.declarativeNetRequest.RuleActionType,
      requestHeaders: [
        { header: "Origin", operation: "set", value: "https://x.com" },
        { header: "Referer", operation: "set", value: "https://x.com/" }
      ]
    },
    condition: {
      urlFilter: "||pscp.tv/",
      resourceTypes: [
        "xmlhttprequest" as chrome.declarativeNetRequest.ResourceType,
        "websocket" as chrome.declarativeNetRequest.ResourceType,
        "other" as chrome.declarativeNetRequest.ResourceType
      ],
      tabIds: [-1]
    }
  }];
}

export async function installPscpOriginRules(): Promise<void> {
  const api = chrome.declarativeNetRequest;
  if (!api?.updateSessionRules) return;
  await api.updateSessionRules({
    removeRuleIds: [PSCP_ORIGIN_RULE_ID],
    addRules: pscpOriginRules()
  });
}
