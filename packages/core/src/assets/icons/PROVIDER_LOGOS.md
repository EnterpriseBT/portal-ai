# AI provider logos (#1269)

The official marks of the AI providers, shown beside each provider's name where providers are chosen and listed (`IconName.Anthropic`, `.OpenAI`, `.Bedrock`, `.Azure`, `.Vertex` in `src/ui/Icon.tsx`). They are bundled, so showing one fetches nothing from a third party, and they are decorative: the provider's name is the label.

A maintainer downloaded each file from its company's brand resources on 2026-12-11 and accepted that company's terms. Each mark stays its owner's trademark and is used here only to name the provider.

| File | Mark | Source |
|---|---|---|
| `anthropic.svg` | Anthropic (company mark) | Anthropic press kit |
| `openai.svg` | OpenAI | openai.com/brand |
| `bedrock.svg` | Amazon Bedrock | AWS Architecture Icons |
| `azure.svg` | Azure OpenAI | Azure Architecture Icons |
| `vertex.svg` | Google Vertex AI | Google Cloud icons |

## Changes from the downloaded files

The marks are drawn inline in the page, many at once, so nothing in a file may reach outside it: no ids that could repeat in the page, and no stylesheet.

- `anthropic.svg`: Anthropic's company mark. Its `<style>` rule (`.st0{fill:#181818}`, which would apply to the whole page) and Illustrator metadata are replaced by `fill="currentColor"` on the path, so it takes the theme's text colour and stays visible in the dark theme.
- `openai.svg`: `fill="black"` → `fill="currentColor"`, for the same reason. OpenAI's guidelines offer the mark in black and in white. Its canvas is also cropped from `0 0 716 716` to `178 178 360 360`, the mark's own bounds. The file builds its clear space into the canvas, which drew the mark at half the size of the others.
- `azure.svg`: the radial gradient (`#83b9f9` → `#0078d4`) becomes a flat `#0078d4`, Azure's brand blue. Every copy of the icon on a page shared the gradient's id, and if the first copy was in a hidden container, Chrome and Safari drew every Azure mark blank.
- `bedrock.svg`: the internal `<title>` (an asset name) is removed, so it can't become the icon's accessible name, along with its unused group ids.
- `vertex.svg`: its unused group ids are removed.

Clear space: the marks are shown at icon size beside the provider's name, 8px apart. They don't reserve the clear space each brand's guidelines ask for around a standalone logo.

Nothing else is edited: each file keeps its paths and `viewBox` (OpenAI's cropped as above). Replacing a mark means replacing its file, re-applying the rules above, and updating this table.
