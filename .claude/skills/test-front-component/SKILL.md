---
name: test-front-component
description: Creates unit tests for React frontend components using Vitest and React Testing Library, following accessibility-first best practices.
---

# Frontend Component Testing Skill

This skill provides instructions and best practices for testing React components in the Verseau frontend using Vitest and React Testing Library.

## Tech Stack

- **Testing Framework**: Vitest
- **Component Testing**: `@testing-library/react`
- **User Interactions**: `fireEvent` from `@testing-library/react`
- **Matchers**: `@testing-library/jest-dom/vitest`
- **Environment**: jsdom

## Core Principles

### 1. Test Structure (AAA Pattern)

Structure tests using Arrange-Act-Assert:

```typescript
it('loads and displays greeting', async () => {
  // ARRANGE - setup the component
  render(<MyComponent prop="value" />);

  // ACT - perform user interactions
  fireEvent.click(screen.getByRole('button', { name: /submit/i }));

  // ASSERT - verify the expected outcome
  expect(await screen.findByRole('heading', { name: 'Success' })).toBeInTheDocument();
});
```

### 2. Query Priority (Accessibility-First)

Use queries in this priority order to write accessible tests:

1. **`getByRole`** - Top preference for most elements (buttons, headings, links, etc.)
   ```typescript
   screen.getByRole('button', { name: /submit/i });
   screen.getByRole('heading', { level: 1 });
   screen.getByRole('link', { name: /learn more/i });
   ```

2. **`getByLabelText`** - Preferred for form fields
   ```typescript
   screen.getByLabelText('Email');
   screen.getByLabelText(/mot de passe/i);
   ```

3. **`getByPlaceholderText`** - Only if no label exists
   ```typescript
   screen.getByPlaceholderText('Search...');
   ```

4. **`getByText`** - For non-interactive elements (divs, spans, paragraphs)
   ```typescript
   screen.getByText(/bienvenue/i);
   screen.getByText('Erreur détectée');
   ```

5. **`getByDisplayValue`** - For form elements with filled-in values
   ```typescript
   screen.getByDisplayValue('current value');
   ```

6. **`getByAltText`** - For images
   ```typescript
   screen.getByAltText('Logo de l\'application');
   ```

7. **`getByTestId`** - Last resort when other queries aren't possible
   ```typescript
   screen.getByTestId('custom-element');
   ```

### 3. Query Types

| Query Type | No Match | 1 Match | >1 Match | Async |
|------------|----------|---------|----------|-------|
| `getBy...` | Throws | Returns | Throws | No |
| `queryBy...` | Returns null | Returns | Throws | No |
| `findBy...` | Throws | Returns | Throws | Yes |
| `getAllBy...` | Throws | Returns [] | Returns [] | No |
| `queryAllBy...` | Returns [] | Returns [] | Returns [] | No |
| `findAllBy...` | Throws | Returns [] | Returns [] | Yes |

**Usage Guidelines:**
- Use `getBy*` for elements that should be present immediately
- Use `queryBy*` to assert an element is NOT present: `expect(screen.queryByText('Error')).not.toBeInTheDocument()`
- Use `findBy*` for elements that appear asynchronously (returns Promise)
- Use `*All*` variants when multiple elements are expected

### 4. User Interactions

Use `fireEvent` with accessible queries and assert the resulting behavior. Use `findBy*` when the UI updates asynchronously after the event.

```typescript
import { fireEvent, render, screen } from '@testing-library/react';

it('submits the entered email', async () => {
  render(<Form />);

  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'test@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: /submit/i }));
  expect(await screen.findByText('Email sent')).toBeInTheDocument();
});
```

### 5. Scoping with `within`

Use `within` to query within a specific container:

```typescript
import { render, screen, within } from '@testing-library/react';

it('should find elements within container', () => {
  render(<DataTable />);

  const row = screen.getByRole('row', { name: /john doe/i });
  const editButton = within(row).getByRole('button', { name: /edit/i });

  expect(editButton).toBeInTheDocument();
});
```

### 6. Helper Functions

Create reusable helper functions for common queries or actions:

```typescript
// Extract common queries as helper functions at the top of the file
const getStatCard = (label: string) => {
  const labelElement = screen.getByText(label);
  const container = labelElement.closest('.fr-col') as HTMLElement;
  expect(container).toBeInTheDocument();
  return container;
};

const clickButton = (name: string | RegExp) => {
  const button = screen.getByRole('button', { name });
  fireEvent.click(button);
};

const expectStatCardCount = (label: string, count: string) => {
  const statCard = getStatCard(label);
  const countElement = within(statCard).getByText(count);
  expect(countElement).toHaveClass('fr-h2', 'fr-mb-0');
  return countElement;
};
```

## File Organization

- Place direct component tests alongside the component: `MyComponent.spec.tsx`
- Extend a page or feature spec when it already exercises the behavior. Add a direct spec when the behavior needs focused coverage.
- Use `describe` blocks to group related tests
- Use `it` for individual test cases with descriptive names

## Template

```tsx
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MyComponent } from './MyComponent';

// Helper functions at the top
const getSubmitButton = () => screen.getByRole('button', { name: /submit/i });

describe('MyComponent', () => {
  // Test fixture data
  const defaultProps = {
    title: 'Test Title',
    onSubmit: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders null when no data is provided', () => {
    const { container } = render(<MyComponent {...defaultProps} data={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the title and main elements', () => {
    render(<MyComponent {...defaultProps} data={['item1']} />);

    expect(screen.getByRole('heading', { name: /test title/i })).toBeInTheDocument();
    expect(getSubmitButton()).toBeEnabled();
  });

  it('calls onSubmit when form is submitted', () => {
    render(<MyComponent {...defaultProps} data={['item1']} />);

    fireEvent.click(getSubmitButton());

    expect(defaultProps.onSubmit).toHaveBeenCalledTimes(1);
  });

  it('disables submit button during loading', () => {
    render(<MyComponent {...defaultProps} data={['item1']} isLoading />);

    expect(getSubmitButton()).toBeDisabled();
  });

  it('shows error message when validation fails', async () => {
    render(<MyComponent {...defaultProps} data={['item1']} />);

    // Leave required field empty and submit
    fireEvent.click(getSubmitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(/champ requis/i);
  });

  describe('with async data', () => {
    it('shows loading state initially', () => {
      render(<MyComponent {...defaultProps} isLoading />);

      expect(screen.getByText(/chargement/i)).toBeInTheDocument();
    });

    it('displays data after loading', async () => {
      render(<MyComponent {...defaultProps} data={['result']} />);

      expect(await screen.findByText('result')).toBeInTheDocument();
    });
  });
});
```

## Common Matchers (jest-dom)

```typescript
// Presence
expect(element).toBeInTheDocument();
expect(element).not.toBeInTheDocument();

// State
expect(element).toBeEnabled();
expect(element).toBeDisabled();
expect(element).toBeVisible();
expect(element).toBeChecked();

// Content
expect(element).toHaveTextContent('text');
expect(element).toHaveValue('value');
expect(element).toHaveDisplayValue('display');

// Attributes & Classes
expect(element).toHaveAttribute('href', '/path');
expect(element).toHaveClass('fr-btn', 'fr-btn--primary');
expect(element).toHaveStyle({ color: 'red' });

// Accessibility
expect(element).toHaveAccessibleName('Submit form');
expect(element).toHaveAccessibleDescription('Click to submit');
```

## Testing DSFR Components

DSFR components use specific class patterns. Use role-based queries when possible:

```typescript
// Button
screen.getByRole('button', { name: /envoyer/i });

// Input with label
screen.getByLabelText('Identifiant');

// Alert/Notice
screen.getByRole('alert');

// Accordion - click the button to expand
const accordionButton = screen.getByRole('button', { name: /voir les détails/i });
fireEvent.click(accordionButton);
expect(screen.getByText('Contenu détaillé')).toBeVisible();

// Modal/Dialog
screen.getByRole('dialog');

// Navigation links
screen.getByRole('link', { name: /accueil/i });
```

## Running Tests

Run from the repository root.

```bash
# Run all frontend tests
pnpm --filter front test

# Run tests in watch mode
pnpm --filter front test:watch

# Run specific test file
pnpm --filter front exec vitest run ControleGroup.spec.tsx
```

For a focused run, pass the filename directly. In this workspace, `test -- <file>` can run the entire suite.

## Common Pitfalls

1. **Don't use container queries unless necessary** - Prefer `screen` queries for better test readability
2. **Don't use `data-testid` as first choice** - Use accessible queries first (role, label, text)
3. **Use `findBy*` for async content** - It waits for the UI to update
4. **Clear mock call history between tests** - Use `vi.clearAllMocks()` in `beforeEach`
5. **Don't test implementation details** - Test behavior from the user's perspective
6. **Avoid regex in class assertions** - Use `toHaveClass('fr-btn', 'fr-btn--primary')` not regex matching
