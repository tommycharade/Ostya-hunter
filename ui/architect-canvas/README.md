# Ostya Architect canvas in Hunter

This bundle runs the first-party Ostya Architect diagram component within a saved Hunter design or a deployed AWS workload. The Hunter route supplies the selected immutable revision after its normal authorization checks. AWS uses the native topology renderer. Azure uses the original canvas's canonical Mermaid path. The scan evidence page continues to use Hunter's scan viewer.

The component, CSS, service artwork, layout engine, and associated code in `upstream/` were copied from the Ostya Architect working canvas based on commit `776af99feabdae3dc6fe3e4b444d0940279fb266`. The snapshot includes in-progress changes from that working tree. `upstream.sha256` records the original bytes before the integration. The deliberate changes inside this snapshot are:

- `architecture-canvas.tsx` exposes native history and service discussion to Hunter, leaves standalone workspace tabs in the standalone app, and includes the source scan, snapshot, and revision identifiers and digests in SVG exports.
- `architecture-image.tsx` accepts optional live summaries inside the existing service buttons. Hunter handles selection outside the frame.
- `diagram-svg-focus.ts` preserves AWS boundary and service text when highlighting workload routes.
- `diagram-layout-editor.tsx` makes the standalone layout chat optional. Manual layout tools stay available.
- `diagram-layout-store.ts` binds manual layout geometry to the selected Hunter revision. Geometry preferences persist in this browser. Hunter's API remains the source of truth for saved designs.
- `aws-topology.ts` accepts observed Prowler placements so scanned resources never receive a Planned badge.
- `aws-topology-renderer.ts` accepts measured workload nodes and observed boundaries for ELK. It keeps fallback connection captions in the diagram description and omits the visible numbered markers and Connection Key.
- `mermaid-renderer.ts` has its trailing blank line removed for the fork’s whitespace check.

Hunter defaults to ELK Layered. Explicit renderer preferences and the renderer attached to a saved manual layout are preserved.

Deployed workloads use the same DiagramCanvasViewport, DiagramCanvasStage, ArchitectureImage, AWS topology renderer, ELK worker and minimap as saved designs. The workload view always uses ELK Layered. It has no authoring controls or layout store. Its input comes from Hunter's authorised environment projection, including isolated services and expandable groups. Resource buttons report keys to the host, which checks them against the current view. The full findings, reports and membership controls stay in Hunter. Changing the security or data filter leaves the graph geometry intact.

The frame loads after application sign-in and receives data only from its own same-origin host. The frame's response policy blocks network connections and allows framing by that origin. Raw observations and the original scan link remain available in the surrounding Hunter page. A revision outside the native canvas's node, edge, or boundary limits remains available through Design details and its source link.

The Hunter production image builds this bundle from the pinned npm lockfile. For a direct checkout using Node and npm, run `npm ci` and `npm run build` here, then copy `dist/.` into `../public/architect-canvas/` before starting the Hunter UI. See the verification notes in [the Hunter evidence log](../../docs/ostya-hunter-verification.md).
