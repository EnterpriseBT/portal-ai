import { createFileRoute } from "@tanstack/react-router";
import { PublicLayout } from "../layouts/Public.layout";
import { LoginView } from "../views/Login.view";

export const Route = createFileRoute("/login")({
  component: RouteComponent,
  // #1296: no update banner on the sign-in form.
  staticData: { hideUpdateNotice: true },
});

function RouteComponent() {
  return (
    <PublicLayout>
      <LoginView />
    </PublicLayout>
  );
}
