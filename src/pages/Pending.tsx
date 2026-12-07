import { Card, PageHeader } from "../components/ui";

export default function Pending({ title, stage, what }: { title: string; stage: number; what: string }) {
  return (
    <>
      <PageHeader title={title} />
      <Card>
        <p className="font-semibold text-white">Not built yet</p>
        <p className="mt-1 max-w-lg text-sm text-muted">{what} This page is in the navigation and will be completed in Stage {stage}.</p>
      </Card>
    </>
  );
}
