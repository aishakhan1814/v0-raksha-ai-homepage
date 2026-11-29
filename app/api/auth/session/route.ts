import { POST as signout } from "../signout/route.ts";

export async function DELETE(request: Request) {
  return signout(request);
}

export async function POST(request: Request) {
  return signout(request);
}
