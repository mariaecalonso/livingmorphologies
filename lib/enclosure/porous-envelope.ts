/**
 * Public entry for the locked Primary Enclosure.
 * The geometry lives in primary-enclosure.ts and is not edited here.
 * Later enclosure work belongs in derived-enclosure.ts.
 */
export {
  PORE_OPEN,
  ENVELOPE_STRIDE,
  buildPorousEnvelope,
  advanceSlime,
  fillEnvelopeReveal,
  type ClusterVeilAudit,
  type PorousEnvelope,
} from "./primary-enclosure";
