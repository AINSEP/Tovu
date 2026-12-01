import { t as translateForPlayground } from "./playground-i18n";
import "../../styles/playground.css";
import { useAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { usePlaygroundCanvas } from "./hooks/use-playground-canvas.hooks";

/** Assistant whiteboard: the Dock routes surfaces to this empty portal target while mounted.
 * The injected canvas hook registers on attach and clears on detach, restoring inline rendering.
 * Owner decision: no hardcoded examples or manual picker. Keep the target childless;
 * the empty-state sibling is controlled by CSS so portal content has sole ownership.
 */
interface PlaygroundProps {
  /** Injectable seam for the canvas render-target-bus registration hook. Defaults to the real
   *  {@link usePlaygroundCanvas}; a test can pass a fake here to exercise `Playground`'s rendering
   *  without driving the real `playground-render-target-bus` module state. */
  usePlaygroundCanvasHook?: typeof usePlaygroundCanvas;
  useAdminLocaleHook?: typeof useAdminLocale;
}

export function Playground({ usePlaygroundCanvasHook = usePlaygroundCanvas, useAdminLocaleHook = useAdminLocale }: PlaygroundProps = {}) {
  const { registerCanvas } = usePlaygroundCanvasHook();
  const locale = useAdminLocaleHook();
  const t = ({ key }: { key: string }, _options = {}): string => translateForPlayground({ locale, key });

  return (
    <div className="page">
      <div className="page-header">
        <div className="page-header-text">
          <p className="page-kicker">{t({ key: "Studio" })}</p>
          <h1 className="page-title">{t({ key: "Playground" })}</h1>
          <p className="page-description">
            {t({ key: "Ask the assistant to build anything — try “Show a pie chart of my posts vs pages.” Every real component is already available to it." })}
          </p>
        </div>
      </div>

      <div className="card playground-canvas">
        <h2 className="playground-panel-title">{t({ key: "Canvas" })}</h2>
        <div className="playground-canvas-body">
          <div className="playground-render-target" ref={registerCanvas} />
          <p className="playground-empty-state">{t({ key: "Nothing drawn yet — ask the assistant." })}</p>
        </div>
      </div>
    </div>
  );
}
