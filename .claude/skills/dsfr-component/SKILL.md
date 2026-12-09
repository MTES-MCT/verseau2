---
name: dsfr-component
description: Develops, styles, and tests DSFR-compliant React 19 components.
---

# DSFR Component Skill

This skill provides instructions and best practices for creating UI components for the Verseau frontend, based on the [Système de Design de l'État (DSFR)](https://www.systeme-de-design.gouv.fr/).

## Tech Stack
- **Framework**: React 19 (Vite)
- **UI Components**: `@codegouvfr/react-dsfr`
- **Testing**: `vitest` + `@testing-library/react`
- **Icons**: Remix Icon (integrated via `react-dsfr`)

## Core Principles

### 1. DSFR First
- **ALWAYS use DSFR components** whenever possible. Do not reinvent the wheel if a DSFR component exists.
- Check the [Official DSFR Component List](https://www.systeme-de-design.gouv.fr/elements-d-interface) and [React-DSFR documentation](https://components.react-dsfr.gouv.fr/).
- Use `react-dsfr` components (e.g., `Button`, `Input`, `Card`, `Badge`, `Alert`, `Accordion`).

### 2. Styling
- Use **DSFR utility classes** (e.g., `fr-m-2w`, `fr-text--bold`, `fr-container`, `fr-grid-row`) for layout and spacing.
- Avoid custom CSS unless absolutely necessary.
- Use the DSFR spacing system (e.g., `1w` = 4px, `2w` = 8px, `3w` = 12px, etc.).

### 3. Component Structure
- Keep components focused and small.
- Use functional components and TypeScript interfaces for props.
- Put reusable UI in `apps/front/src/components`. Keep page-specific components alongside their feature under `apps/front/src/pages`.

### 4. Testing
- Use `@testing-library/react` to cover user-visible behavior. Colocate a `.spec.tsx` when the component needs direct tests; use an existing page or feature spec when it already exercises that behavior.
- Test for:
    - Proper rendering of DSFR classes.
    - Accessibility (aria-labels, roles).
    - Interaction handling.
- See [test-front-component](../test-front-component/SKILL.md) for examples and focused test commands.

## Workflow

1. **Discovery**: Check if the required UI element exists in [React-DSFR documentation](https://components.react-dsfr.gouv.fr/).
2. **Implementation**: Place the component with shared UI or in its feature directory.
3. **Tests**: Add or update the closest spec that exercises the behavior.
4. **Validation**: From the repository root, run `pnpm --filter front test` and `pnpm --filter front check`.

## Example Template

```tsx
import { ReactNode } from "react";
import { Button } from "@codegouvfr/react-dsfr/Button";
import { fr } from "@codegouvfr/react-dsfr";

interface MyComponentProps {
    title: string;
    description?: string;
    onConfirm: () => void;
}

export const MyComponent = ({ title, description, onConfirm }: MyComponentProps) => {
    return (
        <div className={fr.cx("fr-container", "fr-my-4w")}>
            <div className={fr.cx("fr-grid-row")}>
                <div className={fr.cx("fr-col-12")}>
                    <h1>{title}</h1>
                    {description && <p className={fr.cx("fr-text--lead")}>{description}</p>}
                    <Button onClick={onConfirm}>Confirmer</Button>
                </div>
            </div>
        </div>
    );
};
```
