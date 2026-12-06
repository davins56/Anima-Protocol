import { useNavigate } from "react-router-dom";
import YnStoryImporter from "@/components/import/YnStoryImporter";

/** Full-screen route for bringing a Y/n story into Anima (/import/yn). */
export default function YnImport() {
  const navigate = useNavigate();
  const close = () => (window.history.length > 1 ? navigate(-1) : navigate("/settings"));
  return <YnStoryImporter onClose={close} />;
}
