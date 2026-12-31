/**
 * The Media screen's `?id=` link, plus the open asset published as the screen's entry, so the
 * assistant's page context names the asset the operator has open. Only an asset the loaded library
 * holds is published: an id the list does not contain (deleted, purged or mistyped) reports none.
 * @complexity O(n) over the loaded media, once per render, like the link hook's own not-found check.
 */
export { useMediaItemLinkWithScreenEntry as useMediaItemLinkWithAgentEntry } from "./use-media-item-screen-entry.hooks";
