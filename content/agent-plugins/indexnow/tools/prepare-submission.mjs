const endpoint = "https://api.indexnow.org/indexnow";

/** IndexNow needs the exact canonical host and publication URLs, with no fragment or credentials. */
function submissionUrl({ input, origin }, _optional = {}) {
  const url = new URL(input);
  // IndexNow associates the entire batch with a single verified host.
  if (url.origin !== origin || url.username || url.password || input.includes("#")) {
    throw new Error("Every submitted URL must be on the canonical origin, without credentials or fragments.");
  }
  return url.href;
}

export default {
  invoke({ input }, _optional = {}) {
    const site = new URL(input.siteOrigin);
    // Reject origin paths and ports because the key file is served from the public HTTPS root.
    if (site.protocol !== "https:" || site.port || ![site.origin, `${site.origin}/`].includes(input.siteOrigin)) {
      throw new Error("Use the canonical HTTPS site origin without a path or port.");
    }
    const urlList = [...new Set(input.urlList.map(url => submissionUrl({ input: url, origin: site.origin })))];
    return {
      endpoint,
      method: "POST",
      contentType: "application/json; charset=utf-8",
      body: { host: site.hostname, key: input.key, keyLocation: `${site.origin}/${input.key}.txt`, urlList },
    };
  },
};
