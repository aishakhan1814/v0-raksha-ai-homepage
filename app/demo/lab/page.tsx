"use client";

import React from "react";
import { DemoWorkspaceShell } from "../../../components/demo/demo-workspace-shell";
import { LabWorkspace } from "../../../components/lab/lab-workspace";

export default function LabDemoPage() {
  return (
    <DemoWorkspaceShell
      requiredRole="lab"
      title="Laboratory Dashboard"
      subtitle="Next Action: Submit pre-lab results & synthetic PDFs (notifying only the assigned coordinator), record C3 crossmatch compatibility, and authorize units."
    >
      {(user) => <LabWorkspace mode="demo" user={user} />}
    </DemoWorkspaceShell>
  );
}
