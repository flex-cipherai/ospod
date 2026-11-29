import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/app-shell";
import { ImportWizard } from "./import-wizard";

export const metadata: Metadata = { title: "Bring your show to Ospod" };

export default function ImportShowPage() {
  return (
    <>
      <Link href="/app/shows/new" className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-slate hover:text-ink">
        <ArrowLeft size={16} aria-hidden="true" /> Add a show
      </Link>
      <PageHeader
        title="Bring your show to Ospod"
        description="Find your show, then bring it over in one click or look around first. Your listeners won't notice a thing."
      />
      <ImportWizard />
    </>
  );
}
