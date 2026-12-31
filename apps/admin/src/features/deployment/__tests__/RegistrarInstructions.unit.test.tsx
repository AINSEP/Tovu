import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RegistrarInstructions } from "../RegistrarInstructions";

describe("Custom domain preview", () => {
  it("shows the exact registrar settings and the next action from provider inspection", () => {
    render(<RegistrarInstructions locale="en" preview={{ providerInspection: { domains: {
      inventoryStatus: "unknown",
      registrarInstructions: { delegation: { domain: "example.com", nameservers: ["ns1.dns.example", "ns2.dns.example"] }, records: [] },
    } } }} />);
    expect(screen.getByText(/open Nameservers for example.com/)).toBeTruthy();
    expect(screen.getByText("ns1.dns.example")).toBeTruthy();
    expect(screen.getByText("ns2.dns.example")).toBeTruthy();
    expect(screen.getByText(/run Preview again/)).toBeTruthy();
  });

  const previewWith = (delegation: Record<string, unknown>) => ({ providerInspection: { domains: {
    inventoryStatus: "unknown",
    registrarInstructions: { delegation: { domain: "example.com", nameservers: ["ns1.dns.example", "ns2.dns.example"], ...delegation }, records: [] },
  } } });

  const REGISTRAR = "Registrar recorded when the domain was added to your hosting provider: Example Registrar";
  const REMOVE = /^Remove these nameservers\. They were recorded when the domain was added to your hosting provider and may be out of date:$/;
  const NO_REGISTRAR = "Tovu doesn’t know your registrar.";
  const NO_PREVIOUS = "Tovu doesn’t know the nameservers this domain used before.";

  it("names the registrar and lists the nameservers to remove and to enter, saying they were recorded earlier", () => {
    render(<RegistrarInstructions locale="en" preview={previewWith({ registrar: "Example Registrar", previousNameservers: ["ns1.old.example", "ns2.old.example"] })} />);
    expect(screen.getByText(REGISTRAR)).toBeTruthy();
    expect(screen.getByText("At your registrar, open Nameservers for example.com.")).toBeTruthy();
    expect(screen.getByText(REMOVE)).toBeTruthy();
    expect(screen.getByText("ns1.old.example")).toBeTruthy();
    expect(screen.getByText("Enter these nameservers:")).toBeTruthy();
    expect(screen.getByText("ns1.dns.example")).toBeTruthy();
    expect(screen.queryByText(/replace the current nameservers with these values/)).toBeNull();
    expect(screen.queryByText(NO_REGISTRAR)).toBeNull();
    expect(screen.queryByText(NO_PREVIOUS)).toBeNull();
  });

  it("says plainly that Tovu does not know a registrar or old nameservers the provider did not report", () => {
    const { unmount } = render(<RegistrarInstructions locale="en" preview={previewWith({})} />);
    expect(screen.getByText(NO_REGISTRAR)).toBeTruthy();
    expect(screen.getByText(NO_PREVIOUS)).toBeTruthy();
    expect(screen.getByText(/replace the current nameservers with these values/)).toBeTruthy();
    expect(screen.queryByText(REMOVE)).toBeNull();
    unmount();
    render(<RegistrarInstructions locale="en" preview={previewWith({ registrar: "Example Registrar" })} />);
    expect(screen.getByText(REGISTRAR)).toBeTruthy();
    expect(screen.queryByText(NO_REGISTRAR)).toBeNull();
    expect(screen.getByText(NO_PREVIOUS)).toBeTruthy();
    expect(screen.getByText(/replace the current nameservers with these values/)).toBeTruthy();
  });

  it("lists old nameservers without a registrar and says the registrar is not known", () => {
    render(<RegistrarInstructions locale="en" preview={previewWith({ previousNameservers: ["ns9.old.example"] })} />);
    expect(screen.getByText(NO_REGISTRAR)).toBeTruthy();
    expect(screen.getByText(REMOVE)).toBeTruthy();
    expect(screen.getByText("ns9.old.example")).toBeTruthy();
    expect(screen.queryByText(NO_PREVIOUS)).toBeNull();
  });

  it("never lists a nameserver to remove that is also to be entered, and ignores malformed values", () => {
    const { unmount } = render(<RegistrarInstructions locale="en" preview={previewWith({ previousNameservers: ["NS1.dns.example", "ns9.old.example", 7, null] })} />);
    expect(screen.getAllByText("ns1.dns.example")).toHaveLength(1);
    expect(screen.queryByText("NS1.dns.example")).toBeNull();
    expect(screen.getByText("ns9.old.example")).toBeTruthy();
    unmount();
    // Every old server is also a new one: they are known, so nothing is claimed unknown and nothing is listed to remove.
    const second = render(<RegistrarInstructions locale="en" preview={previewWith({ previousNameservers: ["ns1.dns.example", "ns2.dns.example"], registrar: 42 })} />);
    expect(screen.queryByText(REMOVE)).toBeNull();
    expect(screen.queryByText(NO_PREVIOUS)).toBeNull();
    expect(screen.getByText(NO_REGISTRAR)).toBeTruthy();
    expect(screen.getByText(/replace the current nameservers with these values/)).toBeTruthy();
    second.unmount();
    render(<RegistrarInstructions locale="en" preview={previewWith({ previousNameservers: "ns9.old.example", registrar: "   " })} />);
    expect(screen.getByText(NO_REGISTRAR)).toBeTruthy();
    expect(screen.getByText(NO_PREVIOUS)).toBeTruthy();
  });

  it("shows the registrar and remove and enter lists in a translated screen without English sentences", () => {
    const { unmount } = render(<RegistrarInstructions locale="es" preview={previewWith({ registrar: "Example Registrar", previousNameservers: ["ns1.old.example"] })} />);
    expect(screen.getByText("Registrador anotado cuando el dominio se añadió a tu proveedor de alojamiento: Example Registrar")).toBeTruthy();
    expect(screen.getByText("En tu registrador, abre Servidores de nombres para example.com.")).toBeTruthy();
    expect(screen.getByText(/^Quita estos servidores de nombres\. Se anotaron/)).toBeTruthy();
    expect(screen.getByText("Introduce estos servidores de nombres:")).toBeTruthy();
    expect(screen.queryByText(/Remove these|Enter these|Registrar recorded|Tovu doesn/)).toBeNull();
    unmount();
    render(<RegistrarInstructions locale="es" preview={previewWith({})} />);
    expect(screen.getByText("Tovu no conoce tu registrador.")).toBeTruthy();
    expect(screen.getByText("Tovu no conoce los servidores de nombres que usaba antes este dominio.")).toBeTruthy();
    expect(screen.queryByText(/Tovu doesn/)).toBeNull();
  });

  it("shows hosting attachment and exact DNS records for the operator to enter", () => {
    render(<RegistrarInstructions locale="en" preview={{ providerInspection: { domains: {
      inventoryStatus: "complete",
      registrarInstructions: {
        attachFirst: { hostname: "www.example.com", projectName: "fixture" },
        records: [{ type: "CNAME", name: "www.example.com", value: "fixture.host.example", where: "dns-records" }],
        managedRecords: [{ action: "remove", type: "A", name: "www.example.com", value: "192.0.2.1", where: "hosting-dns" }],
      },
    } } }} />);
    expect(screen.getByText(/attach www.example.com to fixture before changing DNS/)).toBeTruthy();
    expect(screen.getByText(/Open DNS Records where your domain’s DNS is hosted/)).toBeTruthy();
    expect(screen.getByText("CNAME www.example.com → fixture.host.example")).toBeTruthy();
    expect(screen.getByText("A www.example.com → 192.0.2.1")).toBeTruthy();
  });

  it("shows a localized warning when domain inspection yields no instructions", () => {
    render(<RegistrarInstructions locale="es" preview={{ providerInspection: { domains: {
      inventoryStatus: "unknown",
      message: "Provider could not inspect the domain.",
    } } }} />);
    expect(screen.getByRole("status").textContent).toBe(
      "No se pudo comprobar el dominio personalizado. Revisa la configuración del dominio y los permisos de lectura y vuelve a ejecutar la vista previa.",
    );
  });
});
