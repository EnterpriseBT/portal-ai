import React from "react";
import Box from "@mui/material/Box";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemButton from "@mui/material/ListItemButton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";

export interface LinkListItem {
  id: string;
  href: string;
  /** The item's name, and the start of its link's name. */
  primary: string;
  /** A short detail at the trailing edge: a type, a station, a time. */
  secondary?: string;
  /** #1150: a second line under the name, cut to one line with an ellipsis
   *  so every row keeps one height; the full text is its tooltip. */
  description?: string;
  /** A decorative icon before the name. Say what it means in `secondary`. */
  icon?: React.ReactNode;
  /** A control at the row's end, beside its link rather than inside it
   *  (a link can't hold a button), e.g. a Delete that names its row. */
  action?: React.ReactNode;
}

export interface LinkListProps {
  /** The list's accessible name, e.g. "Recent portals". */
  "aria-label": string;
  items: LinkListItem[];
  /** The router's link (`RouterLink` in the web app); core can't import the
   *  router. Defaults to a plain `<a>`. */
  linkComponent?: React.ElementType;
  id?: string;
}

/**
 * A compact list of links, one line each (#1123): an optional icon, the name,
 * a short detail at the trailing edge, and an optional row action after the
 * link (#1078). An item may add a one-line description under its name
 * (#1150). For lists where a card per item would waste space, like the
 * dashboard's recent portals and favorite stations.
 */
export const LinkList: React.FC<LinkListProps> = ({
  "aria-label": ariaLabel,
  items,
  linkComponent = "a",
  id,
}) => {
  // #1150: when any row has a description, a row without one keeps an empty
  // second line, so the list's rows stay even. It's text, not a fixed
  // height, so rows still grow with their content (at phone width, say).
  const hasDescriptions = items.some((item) => item.description);

  return (
    <List aria-label={ariaLabel} id={id} disablePadding dense>
      {items.map((item, i) => (
        <ListItem key={item.id} disablePadding divider={i < items.length - 1}>
          <ListItemButton
            component={linkComponent}
            href={item.href}
            sx={{ flex: 1, minWidth: 0 }}
          >
            <Stack
              direction="row"
              spacing={1.5}
              alignItems="center"
              flex={1}
              minWidth={0}
            >
              {item.icon && (
                <Box
                  aria-hidden
                  display="flex"
                  color="text.secondary"
                  fontSize="1.25rem"
                >
                  {item.icon}
                </Box>
              )}
              {/* #1150: at phone width the trailing detail drops under the
                  name, so the name keeps the row's width. */}
              <Stack
                direction={{ xs: "column", sm: "row" }}
                alignItems={{ xs: "flex-start", sm: "center" }}
                spacing={{ xs: 0, sm: 1.5 }}
                flex={1}
                minWidth={0}
              >
                <Box flex={1} minWidth={0} width={{ xs: "100%", sm: "auto" }}>
                  <Typography variant="body2" noWrap>
                    {item.primary}
                  </Typography>
                  {item.description ? (
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      component="p"
                      noWrap
                      title={item.description}
                    >
                      {item.description}
                    </Typography>
                  ) : (
                    hasDescriptions && (
                      <Typography
                        variant="caption"
                        component="p"
                        aria-hidden
                        data-testid="link-list-description-spacer"
                      >
                        {"\u00a0"}
                      </Typography>
                    )
                  )}
                </Box>
                {item.secondary && (
                  // Held to the row's width too, so a long detail under the
                  // name at phone width ends in "…" instead of overflowing.
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    noWrap
                    maxWidth="100%"
                  >
                    {item.secondary}
                  </Typography>
                )}
              </Stack>
            </Stack>
          </ListItemButton>
          {/* #1150: in the row's flow, not MUI's absolutely placed
              secondaryAction, whose 48px slot fits only an icon button. */}
          {item.action && (
            <Box display="flex" alignItems="center" flexShrink={0} px={1}>
              {item.action}
            </Box>
          )}
        </ListItem>
      ))}
    </List>
  );
};

export default LinkList;
