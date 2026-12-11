# AI provider logos (#1269)

The official marks of the AI providers, shown beside each provider's name where providers are chosen and listed (`IconName.Anthropic`, `.OpenAI`, `.Bedrock`, `.Azure`, `.Vertex` in `src/ui/Icon.tsx`). They are bundled, so showing one fetches nothing from a third party, and they are decorative: the provider's name is the label.

A maintainer downloaded each file from its company's brand resources on 2026-12-11 and accepted that company's terms. Each mark stays its owner's trademark and is used here only to name the provider.

| File | Mark | Source |
|---|---|---|
| `anthropic.svg` | Anthropic | Anthropic press kit |
| `openai.svg` | OpenAI | openai.com/brand |
| `bedrock.svg` | Amazon Bedrock | AWS Architecture Icons |
| `azure.svg` | Azure OpenAI | Azure Architecture Icons |
| `vertex.svg` | Google Vertex AI | Google Cloud icons |

## Changes from the downloaded files

- `openai.svg`: `fill="black"` → `fill="currentColor"`, so the mark takes the theme's text colour and stays visible in the dark theme. OpenAI's guidelines offer the mark in black and in white.
- `bedrock.svg`: the file's `<title>` (an internal asset name) is removed, so it can't become the icon's accessible name.

Nothing else is edited: each file keeps its colours, paths and `viewBox`. Replacing a mark means replacing its file and updating this table.
