# Citrilith Luma for Jot

The site, standalone example exports, gallery, browser host and local previews use the same Luma tokens and controls. These files belong to the presentation layer. A compiled screen has no dependency on a web font, library or specific renderer.

- [tokens.css](tokens.css) contains the original light palette and the Jot dark counterpart, including raised, pressed and selected states. Switch the root with `data-theme="dark"`. Every embedded preview inherits the complete palette. The site follows the system until the theme button is used. Standalone downloads follow the system.
- [theme.css](../host/theme.css) maps the Luma buttons, field styles, focus states, selection and disabled behavior to semantic HTML and Jot variants. [demo.css](../site/demo.css) contains only the smaller sample layouts and illustrations.
- [bundle.mjs](bundle.mjs) inlines the shared assets for the JavaScript build tools. The Rust CLI embeds the same files at compile time. Browser demos make no font or image requests.
- The SVGs are the Jot, JotScript and JotStyle color exports. Use the light navy page on a light surface, the fine-edge dark variant on dark and the optical 16 or 20 pixel drawings at those sizes. Keep the files intact. The colored keys use light-surface marks even when the site is dark.
- Inter is distributed with the [SIL Open Font License](inter-license.txt). The selected Tabler icons include the [MIT license](icons/LICENSE.txt). The HTML bundles include the applicable notices. Attribution does not imply a grant of rights to the Jot or Citrilith brands.

Use the variables or supply a different stylesheet in a custom host. The current mapping exercises the design system while Jot's styling language is in development.
