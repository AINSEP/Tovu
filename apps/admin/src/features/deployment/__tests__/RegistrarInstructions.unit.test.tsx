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
