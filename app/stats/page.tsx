import { FormulaRoom } from "@/components/stats/FormulaRoom";
import { isIndoorXPEnabled } from "@/lib/indoor-xp-config";

export const dynamic = "force-dynamic";

export default function StatsPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 lg:px-6">
      <FormulaRoom indoorXPEnabled={isIndoorXPEnabled()} />
    </div>
  );
}
