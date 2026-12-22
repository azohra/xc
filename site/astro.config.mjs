import { unified } from "@astrojs/markdown-remark";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import { defineConfig, passthroughImageService } from "astro/config";
import { sidebar } from "./src/lib/sidebar.mjs";

const siteUrl = "https://xc.azohra.com";

export default defineConfig({
  site: siteUrl,
  image: { service: passthroughImageService() },
  markdown: { processor: unified({ smartypants: false }) },
  integrations: [
    starlight({
      title: "xc by Azohra",
      description:
        "Documentation for the @azohra/xc.* packages: IGC flight parsing and XContest scoring, 3D airspace auditing, and browser flight replay.",
      favicon: "/favicon.svg",
      customCss: [
        "@fontsource-variable/instrument-sans",
        "@fontsource/ibm-plex-sans/400.css",
        "@fontsource/ibm-plex-sans/600.css",
        "@fontsource/ibm-plex-sans/700.css",
        "@fontsource/ibm-plex-mono/400.css",
        "/src/styles/starlight.css",
      ],
      components: {
        ThemeProvider: "./src/components/starlight/ThemeProvider.astro",
        SiteTitle: "./src/components/starlight/SiteTitle.astro",
        Header: "./src/components/starlight/Header.astro",
        Footer: "./src/components/starlight/Footer.astro",
        MobileMenuToggle: "./src/components/starlight/MobileMenuToggle.astro",
        MobileMenuFooter: "./src/components/starlight/MobileMenuFooter.astro",
      },
      editLink: {
        baseUrl: "https://github.com/azohra/xc/edit/main/site/",
      },
      pagefind: true,
      sidebar,
    }),
    mdx(),
    sitemap(),
  ],
  vite: {
    server: { fs: { allow: [".."] } },
    worker: { format: "es" },
  },
});
