export const translationConsent = 'openai:message-translation:v1';
export type SourceLink = {message_id:string; quote:string; url:string};
export type ExtractedItem = {
  kind:'ai_extracted'; label:string; id:number; title:string; summary:string; environment:string; expected_result:string;
  confidence:number; room_id:string; room_name:string; main_id:string; created_at:number; tags:string[];
  sources:SourceLink[]; url:string;
};
export type ExtractionPage = {items:ExtractedItem[]; next_before:string|null};
export const extractionLabel='AIが会話から抽出';
export const retiredBoard={requests:[],next_before:null,successor:'/api/explore/extractions',successor_tool:'list_extracted_items'};
