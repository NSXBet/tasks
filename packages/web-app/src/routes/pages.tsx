import { useParams } from "@tanstack/react-router";

const Page = ({ title, children }: { readonly title: string; readonly children?: React.ReactNode }) => (
  <section className="p-6">
    <h1 className="text-xl font-semibold">{title}</h1>
    <div className="mt-3 text-sm text-muted-foreground">{children}</div>
  </section>
);

export const WelcomePage = () => (
  <Page title="tk web">
    <p>The new app is a skeleton: Inbox and Review arrive in the next steps. List, Board, Graph and Insights are on the legacy page for now.</p>
  </Page>
);
export const InboxPage = () => <Page title="Inbox">Placeholder: the cross-project inbox lands here.</Page>;
export const ReviewPage = () => <Page title="Review">Placeholder: review moves over from the legacy page.</Page>;

export const ProjectPage = () => {
  const { key } = useParams({ from: "/p/$key" });
  return <Page title={`Project ${key}`} />;
};
