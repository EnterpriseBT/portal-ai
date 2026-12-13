# Connector icons (#1277)

The built-in connectors' icons, shown on connector cards (`IconName.ConnectorSandbox`, `.ConnectorFileUpload`, `.ConnectorGoogleSheets`, `.ConnectorMicrosoftExcel`, `.ConnectorRestApi` in `src/ui/Icon.tsx`, picked by a definition's slug through `connectorIconName`). They are the project's own line drawings. They ship with the app, so showing one fetches nothing from another host; until #1277 they loaded from Cloudinary, through a URL the seed stored on each connector definition.

| File | Connector slug |
|---|---|
| `connector-sandbox.svg` | `sandbox` |
| `connector-file-upload.svg` | `file-upload` |
| `connector-google-sheets.svg` | `google-sheets` |
| `connector-microsoft-excel.svg` | `microsoft-excel` |
| `connector-rest-api.svg` | `rest-api` |

Like the provider marks (`PROVIDER_LOGOS.md`), they are drawn inline in the page, many at once, so nothing in a file may reach outside it: no ids, no stylesheet, no external reference. Each keeps its `viewBox` and loses its fixed `width`/`height` and `<title>`: the card's title names the connector, and the icon is hidden from assistive tech.

A new built-in connector adds its file here, its `IconName` and `connectorIconName` entry, and a row in this table, in the same change as its seed entry. A connector with no icon shows its name's first letter.
