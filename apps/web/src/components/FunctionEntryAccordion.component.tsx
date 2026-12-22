import React from "react";

import { Box, Stack, Typography } from "@portalai/core/ui";
import Accordion from "@mui/material/Accordion";
import AccordionDetails from "@mui/material/AccordionDetails";
import AccordionSummary from "@mui/material/AccordionSummary";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";

import { contentEntrySlug } from "@portalai/core/content";
import {
  functionSignature,
  type LibraryFunction,
} from "@portalai/core/registries";

export interface FunctionEntryAccordionUIProps {
  entry: LibraryFunction;
  /** Controlled: the consumer owns which entries are open (#365). */
  expanded: boolean;
  onToggle: () => void;
  /** The entry's heading level: 4 under a family's heading, else 3. */
  headingLevel: 3 | 4;
  /** Ref registry keyed by slug, so a `#function-entry-<slug>` anchor can scroll here. */
  registerEntryRef?: (slug: string, el: HTMLElement | null) => void;
}

/**
 * One library function (#1370): its name and description as the title, then
 * its signature, arguments, an example, when it returns NULL and whether its
 * result changes with the clock. The registry is the only source, so this
 * reads what `function_lookup` gives the assistant.
 */
export const FunctionEntryAccordionUI: React.FC<
  FunctionEntryAccordionUIProps
> = ({ entry, expanded, onToggle, headingLevel, registerEntryRef }) => {
  const slug = contentEntrySlug(entry.name);
  const id = `function-entry-${slug}`;

  return (
    <Accordion
      data-testid={id}
      expanded={expanded}
      onChange={onToggle}
      slotProps={{ heading: { component: `h${headingLevel}` } }}
      ref={(el: HTMLElement | null) => {
        registerEntryRef?.(slug, el);
      }}
    >
      <AccordionSummary
        id={`${id}-header`}
        aria-controls={`${id}-content`}
        expandIcon={<ExpandMoreIcon />}
      >
        <Stack spacing={0.25}>
          <Typography variant="subtitle2" component="span">
            {entry.name}
          </Typography>
          <Typography variant="body2" color="text.secondary" component="span">
            {entry.description}
          </Typography>
        </Stack>
      </AccordionSummary>
      <AccordionDetails>
        <Stack spacing={1.5}>
          <Box>
            <Typography variant="caption" color="text.secondary" component="p">
              Signature
            </Typography>
            <Typography variant="body2" component="code">
              {functionSignature(entry)}
            </Typography>
          </Box>
          {entry.params.length > 0 && (
            <Box>
              <Typography
                variant="caption"
                color="text.secondary"
                component="p"
              >
                Arguments
              </Typography>
              <Box component="dl" sx={{ m: 0 }}>
                {entry.params.map((param) => (
                  <React.Fragment key={param.name}>
                    <Typography variant="body2" component="dt">
                      <code>{param.name}</code>
                      {param.optional ? " (optional)" : ""}
                    </Typography>
                    <Typography
                      variant="body2"
                      color="text.secondary"
                      component="dd"
                      sx={{ ml: 2, mb: 0.5 }}
                    >
                      {param.description}
                    </Typography>
                  </React.Fragment>
                ))}
              </Box>
            </Box>
          )}
          <Box>
            <Typography variant="caption" color="text.secondary" component="p">
              Example
            </Typography>
            <Typography variant="body2" component="code">
              {entry.example}
            </Typography>
          </Box>
          <Box>
            <Typography variant="caption" color="text.secondary" component="p">
              Returns NULL when
            </Typography>
            <Typography variant="body2">
              {entry.nullWhen ?? "It always returns a value."}
            </Typography>
          </Box>
          {entry.volatile && (
            <Typography variant="body2" color="text.secondary">
              Its result changes with the current date and time.
            </Typography>
          )}
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
};
