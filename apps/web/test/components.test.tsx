// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { EmptyState } from '../src/components/EmptyState';
import { ErrorState } from '../src/components/ErrorState';
import { LoadingState } from '../src/components/LoadingState';
import { Layout } from '../src/components/Layout';
import { navigationFor, type Role } from '../src/nav/navigation';
import { t } from '../src/i18n';

afterEach(cleanup);

describe('ErrorState', () => {
  it('shows the request id and calls onRetry', () => {
    const onRetry = vi.fn();
    render(<ErrorState requestId="req-123" onRetry={onRetry} />);
    expect(screen.getByRole('alert').textContent).toContain(t('error.request_id', { id: 'req-123' }));
    fireEvent.click(screen.getByRole('button', { name: t('common.retry') }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('omits retry and request id when not given', () => {
    render(<ErrorState />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(t('error.default_title'))).toBeTruthy();
  });
});

describe('EmptyState', () => {
  it('renders defaults', () => {
    render(<EmptyState />);
    expect(screen.getByText(t('empty.default_title'))).toBeTruthy();
    expect(screen.getByText(t('empty.default_body'))).toBeTruthy();
  });

  it('renders a custom action and text', () => {
    render(<EmptyState title="T" body="B" action={<button type="button">Go</button>} />);
    expect(screen.getByText('T')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Go' })).toBeTruthy();
  });
});

describe('LoadingState', () => {
  it('has role=status with an accessible label', () => {
    render(<LoadingState />);
    expect(screen.getByRole('status').textContent).toContain(t('common.loading'));
  });
});

describe('Layout', () => {
  const links = (role: Role) => {
    render(
      <MemoryRouter>
        <Layout role={role}>
          <p data-testid="content">x</p>
        </Layout>
      </MemoryRouter>,
    );
    return screen.getAllByRole('link').map((a) => a.textContent);
  };

  it.each(['dispatcher', 'accountant'] as Role[])(
    'renders only navigationFor(%s) with translated labels',
    (role) => {
      const expected = navigationFor(role).map((i) => t(i.labelKey));
      expect(links(role)).toEqual(expected);
      expect(screen.getByTestId('content')).toBeTruthy();
    },
  );

  it('differs between dispatcher and accountant', () => {
    expect(navigationFor('dispatcher').map((i) => i.path)).not.toEqual(
      navigationFor('accountant').map((i) => i.path),
    );
  });
});
