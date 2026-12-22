export type NavKey = "playground" | "docs";

export interface NavLink {
  label: string;
  href: string;
  key: NavKey;
}

export const PRODUCT_LINKS: readonly NavLink[] = [
  { label: "Playground", href: "/playground/", key: "playground" },
];

export const DOCS_LINK: NavLink = { label: "Docs", href: "/docs/", key: "docs" };

export const PACKAGE_DOC_LINKS = [
  { label: "core", href: "/docs/core/", pkg: "@azohra/xc.core" },
  { label: "airspace", href: "/docs/airspace/", pkg: "@azohra/xc.airspace" },
  { label: "replay", href: "/docs/replay/", pkg: "@azohra/xc.replay" },
] as const;

export const GITHUB_URL = "https://github.com/azohra/xc";
export const METEO_URL = "https://meteo.azohra.com";

export const NAV_LINKS: readonly NavLink[] = [...PRODUCT_LINKS, DOCS_LINK];
