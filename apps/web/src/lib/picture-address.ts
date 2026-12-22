/** the address of attachment `index` of a message — story 5215: what a message's picture is called on the second computer's page, in place of its place in storage (`paired-chat/pictures.ts` reads it) */
export function pictureAddress(conversationId: string, messageId: string, index: number): string {
  return `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/attachments/${index}/content`;
}
