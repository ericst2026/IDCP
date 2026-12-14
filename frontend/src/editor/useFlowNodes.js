import { useCallback, useEffect, useState } from 'react';
import { applyNodeChanges } from '@xyflow/react';

/**
 * Canvas nodes derived from the flow spec, kept in state so React Flow's own changes (measured sizes,
 * selection, drag positions) are applied instead of thrown away on the next render.
 */
export function useFlowNodes(derived) {
  const [nodes, setNodes] = useState(derived);
  useEffect(() => {
    setNodes((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n]));
      return derived.map((n) => {
        const p = byId.get(n.id);
        return p?.measured ? { ...n, measured: p.measured } : n;
      });
    });
  }, [derived]);
  const onNodesChange = useCallback((changes) => setNodes((nds) => applyNodeChanges(changes, nds)), []);
  return [nodes, onNodesChange];
}
