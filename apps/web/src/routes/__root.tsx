import { createRootRoute, Outlet } from "@tanstack/react-router";
import { QueryClient } from "@tanstack/react-query";
import { NotFoundView } from "../views/NotFound.view";
import { ServerErrorView } from "../views/ServerError.view";
import { LoadingView } from "../views/Loading.view";
import { Authorized } from "../components/Authorized.component";
import { AuthorizedLayout } from "../layouts/Authorized.layout";
import { UpdateBanner } from "../components/UpdateBanner.component";
import { useReleaseArrival } from "../utils/release-arrival.util";
import { useRegisterReleaseArrival } from "../utils/update-notice.context";

// Define router context interface for type safety
export interface RouterContext {
  queryClient: QueryClient;
}

// Root route with minimal layout
export const Route = createRootRoute({
  pendingComponent: LoadingRoute,
  component: RootComponent,
  notFoundComponent: NotFoundRoute,
  errorComponent: ErrorRoute,
});

function RootComponent() {
  // #1128: the signed-in user's "Version X has new release notes" notice. Here rather than
  // in a layout because the root never remounts: every route renders its own
  // layout, and a remount would flicker the banner on each navigation.
  useRegisterReleaseArrival(useReleaseArrival());
  return (
    <>
      <Outlet />
      <UpdateBanner />
    </>
  );
}

function LoadingRoute() {
  return (
    <Authorized>
      <AuthorizedLayout>
        <LoadingView />
      </AuthorizedLayout>
    </Authorized>
  );
}

function NotFoundRoute() {
  return (
    <Authorized>
      <AuthorizedLayout>
        <NotFoundView showBackButton />
      </AuthorizedLayout>
    </Authorized>
  );
}

function ErrorRoute() {
  return (
    <Authorized>
      <AuthorizedLayout>
        <ServerErrorView showBackButton />
      </AuthorizedLayout>
    </Authorized>
  );
}
