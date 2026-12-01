/**
 * Release notes (#1128): which versions have notes is core's bundled data
 * (`@portalai/core/content`), compiled at release. The API image is built
 * from the same commit as the web bundle, residency installs included, so it
 * accepts an acknowledgement for exactly the versions its users can see.
 */

import { findReleaseNote } from "@portalai/core/content";

export class ReleaseNotesService {
  /** Whether `version` ("1.4.0") has compiled release notes. */
  static isKnownVersion(version: string): boolean {
    return findReleaseNote(version) !== undefined;
  }
}
