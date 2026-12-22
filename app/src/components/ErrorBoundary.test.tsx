import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { href, title, useDocumentTitle, type Route } from "../router";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("tab titles (#333)", () => {
  it("names every route", () => {
    expect(title({ name: "overview" })).toBe("SoroCron");
    expect(title({ name: "jobs" })).toBe("Jobs · SoroCron");
    expect(title({ name: "jobs", page: 3 })).toBe("Jobs · SoroCron");
    expect(title({ name: "job", id: 12n })).toBe("Job #12 · SoroCron");
    expect(title({ name: "my-jobs" })).toBe("My jobs · SoroCron");
    expect(title({ name: "new" })).toBe("New job · SoroCron");
    expect(title({ name: "keeper" })).toBe("Keeper · SoroCron");
    expect(title({ name: "registry" })).toBe("Registry · SoroCron");
    expect(title({ name: "not-found" })).toBe("Not found · SoroCron");
  });

  it("sets document.title as the route changes", () => {
    function Titled({ route }: { route: Route }) {
      useDocumentTitle(route);
      return null;
    }
    const { rerender } = render(<Titled route={{ name: "jobs" }} />);
    expect(document.title).toBe("Jobs · SoroCron");
    rerender(<Titled route={{ name: "job", id: 42n }} />);
    expect(document.title).toBe("Job #42 · SoroCron");
    rerender(<Titled route={{ name: "keeper" }} />);
    expect(document.title).toBe("Keeper · SoroCron");
  });
});

function Thrower({ message }: { message: string }): never {
  throw new Error(message);
}

/** A stand-in for the shell: a header outside the boundary that changes the "route". */
function Harness() {
  const [route, setRoute] = useState("broken");
  return (
    <>
      <header>
        <button onClick={() => setRoute("broken")}>Broken page</button>
        <button onClick={() => setRoute("fine")}>Fine page</button>
      </header>
      <ErrorBoundary resetKey={route}>{route === "broken" ? <Thrower message="Job #7 has no schedule" /> : <p>Fine page content</p>}</ErrorBoundary>
    </>
  );
}

describe("page error boundary (#334)", () => {
  it("shows the error, a link to the overview and Reload, and keeps the header working", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<Harness />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Something went wrong on this page");
    expect(alert.textContent).toContain("Job #7 has no schedule");
    expect(screen.getByRole("link", { name: "Go to overview" }).getAttribute("href")).toBe(href({ name: "overview" }));
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();

    // The header is outside the boundary and still responds; navigating clears the error.
    fireEvent.click(screen.getByRole("button", { name: "Fine page" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Fine page content")).toBeTruthy();

    // A page that throws again is caught again.
    fireEvent.click(screen.getByRole("button", { name: "Broken page" }));
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("Reload reloads the window", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalled();
  });
});
