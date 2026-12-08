import { useEffect, useReducer } from "react";
import type { AppState, Bridge, OverlayEvent } from "../shared/types";
import { createDemoBridge } from "./demo";

/** The preload bridge inside the app; a self-running demo when the page is opened in a browser. */
export const bridge: Bridge = (window as { phoneai?: Bridge }).phoneai ?? createDemoBridge();

function reduce(state: AppState | null, event: OverlayEvent): AppState | null {
  if (event.type === "state") return event.state;
  if (!state) return state;
  return {
    ...state,
    turns: state.turns.map((turn) =>
      turn.id === event.turnId
        ? { ...turn, text: turn.text + (event.text ?? ""), reasoning: turn.reasoning + (event.reasoning ?? "") }
        : turn,
    ),
  };
}

/** Snapshots replace the state; deltas append streamed text to one turn. */
export function useOverlayState() {
  const [state, dispatch] = useReducer(reduce, null);
  useEffect(() => {
    let alive = true;
    const off = bridge.onEvent(dispatch);
    void bridge.getState().then((initial) => {
      if (alive && initial) dispatch({ type: "state", state: initial });
    });
    return () => {
      alive = false;
      off();
    };
  }, []);
  return state;
}
