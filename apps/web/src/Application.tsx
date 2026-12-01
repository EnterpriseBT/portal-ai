import React from "react";

import { RouterProvider } from "@tanstack/react-router";

import { router } from "./router";
import { ApplicationProvider } from "./providers/Application.provider";
import { UpdateNoticeProvider } from "./utils/update-notice.context";

// #884: a completed login navigates (replace) through the router; the session
// stays loading until it lands, and the callback's ?code=&state= go.
const returnAfterLogin = (href: string) =>
  router.navigate({ href, replace: true });

export const Application: React.FC = () => {
  return (
    <ApplicationProvider onLoginReturn={returnAfterLogin}>
      <UpdateNoticeProvider>
        {/* The update banner renders in the root route (#1128), inside the
            router, so its See what's new is a router link. */}
        <RouterProvider router={router} />
      </UpdateNoticeProvider>
    </ApplicationProvider>
  );
};
