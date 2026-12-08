import { ArrowRight, Info, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { copy } from "@/copy";

/** M0 visual shell of the send screen. File selection lands in M3 (SEL-1). */
export function SendCard() {
  return (
    <Card className="p-2">
      <div className="group relative flex flex-col items-center rounded-xl border border-dashed border-input bg-muted/40 px-6 py-14 text-center transition-colors hover:border-primary/50 hover:bg-primary-soft">
        <div className="mb-5 grid size-14 place-items-center rounded-2xl bg-primary-soft text-primary ring-1 ring-primary/20">
          <Upload className="size-6" aria-hidden="true" />
        </div>
        <h2 className="font-semibold text-lg tracking-tight">{copy.home.dropTitle}</h2>
        <p className="mt-1 text-muted-foreground text-sm">{copy.home.dropHint}</p>
        <Button size="lg" className="mt-6" disabled>
          {copy.home.choose}
        </Button>
      </div>
      <div className="flex flex-col items-center justify-between gap-2 px-3 py-3 sm:flex-row">
        <p className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
          <Info className="size-3.5" aria-hidden="true" />
          {copy.home.keepOpen}
        </p>
        <Button variant="link" size="sm" className="text-xs" disabled>
          {copy.home.receive}
          <ArrowRight className="size-3.5" />
        </Button>
      </div>
    </Card>
  );
}
