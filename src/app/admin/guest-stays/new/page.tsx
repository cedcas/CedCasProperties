import { prisma } from "@/lib/prisma";
import { checkPermission } from "@/lib/admin-permissions";
import NewGuestStayForm from "@/components/admin/NewGuestStayForm";

export const dynamic = "force-dynamic";

export default async function NewGuestStayPage() {
  const permission = await checkPermission("guestStays");

  if (!permission.ok) {
    return (
      <div className="p-6 lg:p-10 max-w-3xl mx-auto">
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem] mb-3">Add Manual Stay</h1>
        <div className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04]">
          <p className="text-[13.5px] text-charcoal/70">
            {permission.status === 403
              ? "Your account does not have the Guest Stays permission. An admin can switch it on for you under Users."
              : "Your sign-in could not be verified. Sign out and sign in again."}
          </p>
        </div>
      </div>
    );
  }

  const properties = await prisma.property.findMany({
    where: { isActive: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });

  return (
    <div className="p-6 lg:p-10 max-w-2xl mx-auto">
      <div className="mb-6">
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem]">Add Manual Stay</h1>
      </div>
      <NewGuestStayForm properties={properties} />
    </div>
  );
}
