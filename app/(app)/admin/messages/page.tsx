import { redirect } from 'next/navigation';

export default function LegacyAdminMessagesPage() {
  redirect('/admin/trash?tab=archive');
}
