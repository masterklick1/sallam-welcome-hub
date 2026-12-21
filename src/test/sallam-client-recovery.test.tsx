import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SallamClientBoundary } from "@/components/SallamClientLoader";

function ThrowError({ message }: { message: string }): never {
  throw new TypeError(message);
}

describe("SALLAM client module recovery", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("reloads a stale dynamic module once, then offers a manual retry", () => {
    const firstReload = vi.fn();
    const first = render(
      <SallamClientBoundary reload={firstReload}>
        <ThrowError message="Failed to fetch dynamically imported module: /SallamClient.jsx" />
      </SallamClientBoundary>,
    );

    expect(firstReload).toHaveBeenCalledTimes(1);
    first.unmount();

    const secondReload = vi.fn();
    render(
      <SallamClientBoundary reload={secondReload}>
        <ThrowError message="Failed to fetch dynamically imported module: /SallamClient.jsx" />
      </SallamClientBoundary>,
    );

    expect(secondReload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Обновить" }));
    expect(secondReload).toHaveBeenCalledTimes(1);
  });

  it("does not reload automatically for an unrelated application error", () => {
    const reload = vi.fn();
    render(
      <SallamClientBoundary reload={reload}>
        <ThrowError message="Unexpected application state" />
      </SallamClientBoundary>,
    );

    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
