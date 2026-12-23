/**
 * Header set (and overwritten) by the root Pages Function with the origin the
 * browser actually visited, e.g. `https://store.drhasseenah.com`.
 *
 * The Worker's own request URL is its `*.workers.dev` address behind the Pages
 * proxy, so without this it cannot tell a same-origin SPA request on a custom
 * domain from a cross-site one. The Pages Function owns this header; browser
 * cross-origin requests cannot add it without a CORS preflight.
 */
export const PUBLIC_ORIGIN_HEADER = "X-Storesy-Public-Origin";
