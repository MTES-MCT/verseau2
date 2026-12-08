---
name: pfas-controle
description: Adds a new PFAS business control in controleMetierV2Pfas, shared contracts, PDF, UI grouping, and tests.
---

# PFAS Control Skill

Use this when adding a new PFAS-specific business control in the V2 control pipeline.

Reference implementations in `apps/back/src/dossier/controle/metierv2/controleMetierV2Pfas.ts`: `CTL201` and `CTL202` for parameter presence, and `CTL210` for same-sampling campaign checks.

## Rules

- Keep PFAS logic in `apps/back/src/dossier/controle/metierv2/controleMetierV2Pfas.ts` unless the file becomes too large.
- Do not create a Roseau/Lanceleau gateway or repository for PFAS controls. Use `MasaProvider` for reference data.
- When a requirement mentions retrieving nominal capacity from the "J-7 database", use the existing `MasaProvider.findCapaciteNominaleBatch(steuCodes, referenceYear)` method. Do not ask for a J-7 interpretation or add a snapshot/date-based gateway method.
- Use the prepared PFAS samplings or campaigns from `PfasControlContext` according to the rule's scope. Keep eligibility logic shared.
- Put PFAS business rules in `ControleMetierV2Pfas`; use `MasaProvider` for reference data.
- `CTL201` and `CTL202` use `EvenementType.AVERTISSEMENT`. Use the event type requested by the business rule; do not default future controls to `INFORMATION`.
- Use the control number assigned to the business rule, with matching `CTL<number>` and `E2.<number>` identifiers.

## Current PFAS Constants

These already exist in `controleMetierV2Pfas.ts` and should be reused:

```typescript
PFAS_REGLEMENTAIRES_CODES;
AOF_CODE;
FLUORURE_CODE;
PFAS_FINALITE_ANALYSE;
PFAS_CAPACITE_MIN_EH;
```

## Backend Flow

1. Add a method to `ControleMetierV2Pfas`, for example `verify<RuleName>(context: PfasControlContext): ControleIndividuelWithoutSuccess | null`.
2. Reuse the context built by `buildPfasControlContext()`. It derives the reference year, batch-loads nominal capacity once, and prepares eligible samplings and campaigns.
3. Return `null` when the control cannot be evaluated or has no matching business scope. Return the control name with `errors: []` when it was evaluated successfully without errors. Persistence stays in `ControleMetierV2Service.execute()`.
4. For a rule scoped to an individual sampling event, inspect the analyses on that sampling. Emit one error per failing sampling; do not deduplicate by date unless explicitly requested.
5. Build `ControleError` entries with the matching error code, typed `params`, and requested `EvenementType`.
6. Add the new method to the control list in `verifyPfasControls()`. `ControleMetierV2Service.execute()` already calls that entry point and appends the PFAS results to the standard controls.

## Shared Contracts

Update `packages/dossier/src/controle/controleResult.ts`:

- Add the new `ControleName` value and its `ControleDescription` entry.

Update `packages/dossier/src/controle/evenement.ts`:

- Add the matching `ErrorCode` entry, following `E2_210 = 'E2.210'`.
- Add its `ErrorParamsMap` entry with explicit tuple labels.

Update `packages/dossier/src/controle/messages.ts`:

- Add a `case` for the new error code and a message helper named for the control number, following `buildErrorMessage210`.

Update `packages/dossier/src/controle/messages.spec.ts` with the exact expected message.

## Frontend And PDF

Update `apps/front/src/pages/Controle.tsx`:

- Add the new control name to `PFAS_CONTROLE_NAMES` so it appears under `Contrôles PFAS`.

If a new event type is used, update these files too:

- `apps/front/src/types/controle.types.ts`
- `apps/front/src/helper/controleFilterHelper.ts`
- `apps/front/src/helper/controleIconHelper.ts`
- `apps/front/src/hooks/useControleStatistics.ts`
- `apps/front/src/hooks/useControleTableData.ts`
- `apps/front/src/components/ControleResultBadges.tsx`
- `apps/back/src/dossier/rapport/rapportPdfGenerator.service.ts`

Update `apps/back/src/dossier/rapport/generateDummyPdf.ts` with a representative dummy control row for the new PFAS control.

## Tests

Backend unit tests:

- Add cases to `apps/back/src/dossier/controle/metierv2/controleMetierV2Pfas.spec.ts`.
- Cover trigger, successful evaluation, out-of-scope data, exact threshold boundaries, missing reference data, and expected `EvenementType`.
- For per-sampling rules, verify that the required parameter is searched in the same prélèvement and that repeated dates still produce one error per failing prélèvement unless the requirement says otherwise.
- Update `controleMetierV2.service.spec.ts` expectations for control order and count when the new control affects them.

Frontend tests:

- Add a representative row for the new control to `apps/front/src/pages/Controle.spec.tsx` and verify its PFAS grouping and message.
- Add component/helper tests only when a new event type or new display behavior is introduced.

## Verification Commands

Run the most targeted checks first:

```bash
pnpm --filter back test:unit controleMetierV2Pfas.spec.ts controleMetierV2.service.spec.ts
pnpm --filter @lib/dossier test messages.spec.ts
pnpm --filter @lib/dossier build
pnpm --filter front exec vitest run Controle.spec.tsx
pnpm --filter front check
pnpm --filter back build
```

Run targeted lint on modified files when global lint is blocked by unrelated existing issues:

```bash
pnpm --filter back exec eslint <modified-backend-files>
pnpm --filter front exec eslint <modified-frontend-files>
```

## Checklist

1. PFAS logic added to `ControleMetierV2Pfas`.
2. New control registered in `verifyPfasControls()`.
3. `ControleName`, description, `ErrorCode`, `ErrorParamsMap`, and message added.
4. `PFAS_CONTROLE_NAMES` updated for the PFAS UI group.
5. `generateDummyPdf.ts` contains a representative row.
6. Unit and frontend tests updated.
7. Targeted tests/checks pass.

## Anti-Patterns

- Do not query Roseau/Lanceleau directly from the PFAS service.
- Do not mark a PFAS control as `INFORMATION` by default. Use the severity requested by the business rule.
- Do not add backward-compatibility branches unless persisted data or external consumers require them.
- Do not duplicate PFAS constants across files.
