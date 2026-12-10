import React from "react";

import type { AiModelAttribution } from "@portalai/core/registries";

import { ModelAttributionLabel } from "../components/ModelAttributionLabel.component";

/**
 * The labels for a step whose AI work may have run on more than one model
 * (#1180): one line per model, or `null` when none ran, so a step renders
 * nothing rather than an empty slot.
 */
export function modelAttributionLabels(
  models: AiModelAttribution[] | undefined,
  verb: string
): React.ReactNode {
  if (!models || models.length === 0) return null;
  return models.map((model) => (
    <ModelAttributionLabel
      key={`${model.modelId}:${model.account}`}
      model={model}
      verb={verb}
    />
  ));
}
