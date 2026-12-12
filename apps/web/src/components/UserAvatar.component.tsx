import React from "react";

import { Avatar, Icon, IconName } from "@portalai/core/ui";

import { userInitials } from "../utils/user-initials.util";

export interface UserAvatarUIProps {
  name?: string | null;
  email?: string | null;
  /** Width and height in px, or per breakpoint. */
  size: number | { xs: number; sm: number };
}

const scale = (size: UserAvatarUIProps["size"], f: number) =>
  typeof size === "number" ? size * f : { xs: size.xs * f, sm: size.sm * f };

/**
 * A user's avatar (#1282): their initials, or a person icon when there's no
 * name or email. Never a picture, for every identity provider alike: a
 * provider's picture URL points at a third party (Gravatar, Google) that
 * every signed-in browser would contact. It is decoration; the user's name
 * is shown beside it wherever it appears.
 */
export const UserAvatarUI: React.FC<UserAvatarUIProps> = ({
  name,
  email,
  size,
}) => {
  const initials = userInitials(name, email);
  return (
    <Avatar
      aria-hidden
      data-testid="user-avatar"
      sx={{
        width: size,
        height: size,
        flexShrink: 0,
        fontSize: scale(size, 0.4),
      }}
    >
      {initials ?? <Icon name={IconName.Person} fontSize="inherit" />}
    </Avatar>
  );
};
