import React from "react";

import SandboxIcon from "../assets/icons/connector-sandbox.svg";
import FileUploadIcon from "../assets/icons/connector-file-upload.svg";
import GoogleSheetsIcon from "../assets/icons/connector-google-sheets.svg";
import MicrosoftExcelIcon from "../assets/icons/connector-microsoft-excel.svg";
import RestApiIcon from "../assets/icons/connector-rest-api.svg";

/**
 * The built-in connectors' icons (#1277). They ship with the app, so drawing
 * one fetches nothing from a third party; they used to load from a URL the
 * seed stored. `Icon` loads this module only when it first draws one, as it
 * does the AI provider marks (#1269), and svgr turns each file into a
 * component at build time.
 */
type SvgMark = React.FC<React.SVGProps<SVGSVGElement>>;

export type ConnectorMarkName =
  | "connector_sandbox"
  | "connector_file_upload"
  | "connector_google_sheets"
  | "connector_microsoft_excel"
  | "connector_rest_api";

const MARKS = {
  connector_sandbox: SandboxIcon,
  connector_file_upload: FileUploadIcon,
  connector_google_sheets: GoogleSheetsIcon,
  connector_microsoft_excel: MicrosoftExcelIcon,
  connector_rest_api: RestApiIcon,
} as unknown as Record<ConnectorMarkName, SvgMark>;

export interface ConnectorMarkProps {
  connector: ConnectorMarkName;
}

/** An icon file at its own viewBox, filling the icon box it's drawn in. */
const ConnectorMark: React.FC<ConnectorMarkProps> = ({ connector }) => {
  const Mark = MARKS[connector];
  return <Mark width="100%" height="100%" />;
};

export default ConnectorMark;
