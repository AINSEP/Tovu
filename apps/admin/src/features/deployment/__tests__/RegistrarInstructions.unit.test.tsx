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

  it("names the registrar and lists the nameservers to remove and to enter", () => {
    render(<RegistrarInstructions locale="en" preview={previewWith({ registrar: "Example Registrar", previousNameservers: ["ns1.old.example", "ns2.old.example"] })} />);
    expect(screen.getByText("Registrar on record: Example Registrar")).toBeTruthy();
    expect(screen.getByText("At your registrar, open Nameservers for example.com.")).toBeTruthy();
    expect(screen.getByText("Remove these nameservers:")).toBeTruthy();
    expect(screen.getByText("ns1.old.example")).toBeTruthy();
    expect(screen.getByText("Enter these nameservers:")).toBeTruthy();
    expect(screen.getByText("ns1.dns.example")).toBeTruthy();
    expect(screen.queryByText(/replace the current nameservers with these values/)).toBeNull();
  });

  it("keeps the plain wording when the old nameservers are missing, and shows a registrar alone", () => {
    render(<RegistrarInstructions locale="en" preview={previewWith({ registrar: "Example Registrar" })} />);
    expect(screen.getByText("Registrar on record: Example Registrar")).toBeTruthy();
    expect(screen.getByText(/replace the current nameservers with these values/)).toBeTruthy();
    expect(screen.queryByText("Remove these nameservers:")).toBeNull();
    expect(screen.queryByText("Enter these nameservers:")).toBeNull();
  });

  it("never lists a nameserver to remove that is also to be entered, and ignores malformed values", () => {
    const { unmount } = render(<RegistrarInstructions locale="en" preview={previewWith({ previousNameservers: ["NS1.dns.example", "ns9.old.example", 7, null] })} />);
    expect(screen.getAllByText("ns1.dns.example")).toHaveLength(1);
    expect(screen.queryByText("NS1.dns.example")).toBeNull();
    expect(screen.getByText("ns9.old.example")).toBeTruthy();
    unmount();
    render(<RegistrarInstructions locale="en" preview={previewWith({ previousNameservers: ["ns1.dns.example", "ns2.dns.example"], registrar: 42 })} />);
    expect(screen.queryByText("Remove these nameservers:")).toBeNull();
    expect(screen.queryByText(/Registrar on record/)).toBeNull();
    expect(screen.getByText(/replace the current nameservers with these values/)).toBeTruthy();
  });

  it("shows the registrar and remove and enter lists in a translated screen without English sentences", () => {
    render(<RegistrarInstructions locale="es" preview={previewWith({ registrar: "Example Registrar", previousNameservers: ["ns1.old.example"] })} />);
    expect(screen.getByText("Registrador asociado: Example Registrar")).toBeTruthy();
    expect(screen.getByText("En tu registrador, abre Servidores de nombres para example.com.")).toBeTruthy();
    expect(screen.getByText("Quita estos servidores de nombres:")).toBeTruthy();
    expect(screen.getByText("Introduce estos servidores de nombres:")).toBeTruthy();
    expect(screen.queryByText(/Remove these|Enter these|Registrar on record/)).toBeNull();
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
