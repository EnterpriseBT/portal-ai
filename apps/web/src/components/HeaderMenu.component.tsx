import React, { useState } from "react";
import {
  Menu,
  MenuItem,
  BaseIconButton,
  ListItemIcon,
  ListItemText,
  Icon,
  IconName,
  Typography,
  Divider,
  visuallyHidden,
} from "@portalai/core/ui";
import { sdk } from "../api/sdk";
import { Link } from "@tanstack/react-router";
import { OrgSwitcher } from "./OrgSwitcher.component";
import { UserAvatarUI } from "./UserAvatar.component";

export interface HeaderMenuUIProps {
  label?: string;
  /** Stands in for the name's initials when there is no name (#1282). */
  email?: string;
  children?: React.ReactNode;
}

/** A menu item that can be chosen: not a label row, not disabled. */
const isMenuItem = (target: EventTarget): boolean =>
  target instanceof HTMLElement &&
  /^menuitem/.test(target.getAttribute("role") ?? "") &&
  target.getAttribute("aria-disabled") !== "true";

export const HeaderMenuUI: React.FC<HeaderMenuUIProps> = ({
  label,
  email,
  children,
}) => {
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const open = Boolean(anchorEl);

  const handleClick = (event: React.MouseEvent<HTMLElement>) => {
    setAnchorEl(event.currentTarget);
  };

  const handleClose = () => {
    setAnchorEl(null);
  };

  return (
    <>
      <BaseIconButton
        color="inherit"
        onClick={handleClick}
        size="small"
        // Named by its visible text, the user's name (WCAG 2.5.3, #797).
        aria-controls={open ? "account-menu" : undefined}
        aria-haspopup="menu"
        aria-expanded={open ? "true" : undefined}
        sx={(theme) => ({
          display: "flex",
          gap: 1,
          alignItems: "center",
          borderRadius: `${theme.shape.borderRadius}px`,
        })}
      >
        {/* Shown from sm up; on xs it's visually hidden but still the
            button's name. With no user name, it reads "Account". */}
        <Typography
          variant="body2"
          sx={(theme) => ({
            [theme.breakpoints.down("sm")]: visuallyHidden,
            ...(!label && visuallyHidden),
          })}
        >
          {label || "Account"}
        </Typography>
        {/* Decorative: the name is already the button's text. */}
        <UserAvatarUI name={label} email={email} size={32} />
      </BaseIconButton>
      <Menu
        id="account-menu"
        anchorEl={anchorEl}
        open={open}
        onClose={handleClose}
        onClick={handleClose}
        // A menu item chosen from the keyboard closes the menu too (#797
        // smoke). MUI runs an item's onClick from its keydown (Enter) or
        // keyup (Space) handler, which never reaches the Menu's onClick.
        slotProps={{
          list: {
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" && isMenuItem(e.target)) handleClose();
            },
            onKeyUp: (e: React.KeyboardEvent) => {
              if (e.key === " " && isMenuItem(e.target)) handleClose();
            },
          },
        }}
        transformOrigin={{ horizontal: "right", vertical: "top" }}
        anchorOrigin={{ horizontal: "right", vertical: "bottom" }}
      >
        {children}
      </Menu>
    </>
  );
};

export const HeaderMenu: React.FC = () => {
  const { user } = sdk.auth.session();
  const { logout } = sdk.auth.logout();
  const handleLogout = () => {
    logout();
  };

  return (
    <HeaderMenuUI label={user?.name} email={user?.email}>
      {/* OrgSwitcher owns the org display: a plain label for one org, a
          compact dropdown for several. */}
      <OrgSwitcher />
      <Divider />
      <MenuItem component={Link} to="/settings">
        <ListItemIcon>
          <Icon name={IconName.Settings} fontSize="small" />
        </ListItemIcon>
        <ListItemText>Settings</ListItemText>
      </MenuItem>
      <MenuItem component={Link} to="/help">
        <ListItemIcon>
          <Icon name={IconName.HelpOutline} fontSize="small" />
        </ListItemIcon>
        <ListItemText>Help</ListItemText>
      </MenuItem>
      <MenuItem onClick={handleLogout}>
        <ListItemIcon>
          <Icon name={IconName.Logout} fontSize="small" />
        </ListItemIcon>
        <ListItemText>Logout</ListItemText>
      </MenuItem>
    </HeaderMenuUI>
  );
};
