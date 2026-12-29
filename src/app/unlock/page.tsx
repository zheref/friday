import { UnlockForm } from "@/components/UnlockForm";

export const metadata = { title: "Friday · unlock" };

export default function Unlock() {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <UnlockForm />
    </main>
  );
}
