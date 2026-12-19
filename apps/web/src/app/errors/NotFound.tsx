import { isRouteErrorResponse, Link, useRouteError } from 'react-router';
import { Button, DotHeading, ErrorState } from '@/design/components';
import { isApiError } from '@/lib/api/errors';

export function RouteErrorBoundary() {
  const error = useRouteError();

  if (isRouteErrorResponse(error)) {
    return (
      <div className="mx-auto max-w-xl py-16">
        <ErrorState
          title={`${error.status} ${error.statusText}`}
          message={typeof error.data === 'string' ? error.data : 'Unable to load this page.'}
          onRetry={() => window.location.reload()}
        />
      </div>
    );
  }

  if (isApiError(error)) {
    return (
      <div className="mx-auto max-w-xl py-16">
        <ErrorState
          title={`Error ${error.status}`}
          message={error.message}
          requestId={error.requestId}
          onRetry={() => window.location.reload()}
        />
      </div>
    );
  }

  const message = error instanceof Error ? error.message : 'An unexpected error occurred.';
  return (
    <div className="mx-auto max-w-xl py-16">
      <ErrorState message={message} onRetry={() => window.location.reload()} />
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center justify-center py-20 text-center">
      <p className="font-mono text-xs uppercase tracking-widest text-muted">Error 404</p>
      <DotHeading as="h1" className="mt-3 text-6xl sm:text-7xl">
        LOST REEL
      </DotHeading>
      <p className="mt-4 text-sm text-muted">
        That page isn&apos;t playing right now. Check the address or head back to movies.
      </p>
      <div className="mt-8">
        <Button asChild variant="primary" size="md">
          <Link to="/">Back to movies</Link>
        </Button>
      </div>
    </div>
  );
}
