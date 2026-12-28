/** One spelling for each service's address, so a saved key can be matched to it. */
export const modelAddress = (url: string) => url.trim().replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
