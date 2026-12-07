import { useCurrency } from "../lib/contexts";
import { fxRateLabel } from "../lib/utils";

// The only currency choice in the app (F32): every amount on screen and in exports follows it.
export function CurrencyToggle() {
  const { currency, setCurrency, rate, rateUpdated } = useCurrency();
  return (
    <div className="flex items-center gap-2">
      <span className="hidden lg:inline text-[#8b949e] text-[12px] font-bold whitespace-nowrap" title="Live rate used for JMD amounts and exports">{fxRateLabel(rate, rateUpdated)}</span>
      <div className="flex items-center h-8 rounded-xl overflow-hidden" style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.10)" }}>
        {(["USD", "JMD"] as const).map((c) => (<button key={c} onClick={() => setCurrency(c)} className="h-full px-2.5 text-[13px] font-extrabold transition-all cursor-pointer" style={currency === c ? { background: "#3b82f6", color: "#fff" } : { color: "#8b949e" }}>{c}</button>))}
      </div>
    </div>
  );
}
